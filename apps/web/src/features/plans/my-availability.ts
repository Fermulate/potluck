import { plansKeys, setAvailability, type PlanAvailabilityRow } from '@potluck/api'
import { t } from '@potluck/i18n'
import { toast } from '@potluck/ui'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { slotKey, type PaintLevel } from '@/features/availability/grid'
import { signedInAs } from '@/lib/auth'
import { rpcKeepalive } from '@/lib/rpc-keepalive'
import { supabase } from '@/lib/supabase'
import { planErrorCode, planErrorMessage } from './format'

export type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'error' | 'failed' | 'rejected'

type Times = ReadonlyMap<string, PaintLevel>

/** The viewer's painted slots from the server rows. */
export function mySlots(rows: readonly PlanAvailabilityRow[], userId: string) {
  const map = new Map<string, PaintLevel>()
  for (const r of rows) if (r.user_id === userId) map.set(slotKey(r.slot_start), r.level)
  return map
}

const PAUSE = 700
const RETRIES = 3
const RETRY_DELAY = 1_000

function slotRows(value: Times) {
  return [...value].map(([slot_start, level]) => ({ slot_start, level }))
}

interface Snapshot {
  /** What was painted here, or null while the server's rows stand. */
  edits: Map<string, PaintLevel> | null
  state: SaveState
  rejection: string | null
}

/**
 * One person's times on one plan, from the first paint until the server has them. It lives beside
 * the query cache, not in the painter, so leaving the plan and coming back finds the same unsent
 * map: there is never an older copy waiting somewhere to be sent after a newer one.
 *
 * Every change is saved after a short pause. Saves run one at a time so the server always ends on
 * the latest map; offline it waits for the connection, and a save that fails for a passing reason
 * is retried with backoff, then marked failed, while one the server rejects outright (poll
 * closed, not a member, bad slots) is dropped and the server state refetched. It only ever goes
 * out as the person who painted it: nothing is sent while they are signed out, and the map is
 * dropped once somebody else is signed in.
 */
class MyTimes {
  private snapshot: Snapshot = { edits: null, state: 'idle', rejection: null }
  private pending: Map<string, PaintLevel> | null = null
  private sending: Map<string, PaintLevel> | null = null
  private attempts = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()
  private awake = false

  constructor(
    private readonly queryClient: QueryClient,
    private readonly eventId: string,
    private readonly userId: string,
    private readonly kept: Map<string, MyTimes>,
  ) {}

  readonly get = () => this.snapshot

  readonly subscribe = (listener: () => void) => {
    this.wake()
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size > 0) return
      // The plan was left: no reason to wait out the pause.
      void this.save()
      this.restIfDone()
    }
  }

  readonly change = (next: Map<string, PaintLevel>) => {
    this.wake()
    this.writeCache(next)
    this.pending = next
    this.attempts = 0
    this.set({ edits: next, state: 'saving', rejection: null })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.save(), PAUSE)
  }

  readonly save = async (): Promise<void> => {
    this.stopTimer()
    const next = this.pending
    if (this.sending || !next) return
    const signedIn = signedInAs()
    if (signedIn && signedIn !== this.userId) return this.drop()
    if (!signedIn || !navigator.onLine) {
      this.set({ state: 'offline' })
      return
    }
    this.pending = null
    this.sending = next
    this.set({ state: 'saving' })
    let saved = false
    try {
      await setAvailability(supabase, this.eventId, slotRows(next))
      saved = true
      this.attempts = 0
      if (!this.pending) {
        if (signedInAs() === this.userId) this.writeCache(next)
        this.set({ state: 'saved' })
      }
      for (const queryKey of [
        plansKeys.bestSlots(this.eventId),
        plansKeys.requests(this.eventId),
        plansKeys.timelineAll(),
      ]) {
        void this.queryClient.invalidateQueries({ queryKey })
      }
    } catch (error) {
      this.failed(error, next)
    } finally {
      this.sending = null
    }
    if (saved && this.pending && this.timer === undefined) await this.save()
    this.restIfDone()
  }

  private failed(error: unknown, next: Map<string, PaintLevel>) {
    const id = `availability-${this.eventId}`
    if (planErrorCode(error)) {
      this.stopTimer()
      this.pending = null
      this.set({ edits: null, state: 'rejected', rejection: planErrorMessage(error) })
      toast.error(planErrorMessage(error), { id })
      void this.queryClient.invalidateQueries({ queryKey: plansKeys.event(this.eventId) })
      void this.queryClient.invalidateQueries({ queryKey: plansKeys.availability(this.eventId) })
      return
    }
    // Keep the failed copy unless something newer is already waiting.
    this.pending ??= next
    const willRetry = this.timer !== undefined || this.attempts < RETRIES
    this.set({ state: !navigator.onLine ? 'offline' : willRetry ? 'error' : 'failed' })
    // The line under the grid tells of a save being tried again; only giving up is worth
    // interrupting for.
    if (!willRetry && navigator.onLine) {
      toast.error(t('events.errors.saveGaveUp'), {
        id,
        action: { label: t('common.retry'), onClick: () => void this.save() },
      })
    }
    if (this.timer === undefined && this.attempts < RETRIES) {
      this.attempts += 1
      this.timer = setTimeout(() => void this.save(), RETRY_DELAY * 2 ** (this.attempts - 1))
    }
  }

  private set(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  private stopTimer() {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private writeCache(value: Times) {
    this.queryClient.setQueryData<PlanAvailabilityRow[]>(
      plansKeys.availability(this.eventId),
      (rows) =>
        rows && [
          ...rows.filter((r) => r.user_id !== this.userId),
          ...[...value].map(([slot, level]) => ({
            event_id: this.eventId,
            user_id: this.userId,
            slot_start: slot,
            level,
          })),
        ],
    )
  }

  private drop() {
    this.stopTimer()
    this.pending = null
    this.set({ edits: null, state: 'idle', rejection: null })
    this.restIfDone()
  }

  /** Listens and stays findable for as long as it is on screen or has something to send. */
  private wake() {
    if (this.awake) return
    this.awake = true
    this.kept.set(keyOf(this.eventId, this.userId), this)
    document.addEventListener('visibilitychange', this.onHide)
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('online', this.onOnline)
  }

  private restIfDone() {
    if (this.listeners.size > 0 || this.pending || this.sending || !this.awake) return
    this.awake = false
    this.kept.delete(keyOf(this.eventId, this.userId))
    document.removeEventListener('visibilitychange', this.onHide)
    window.removeEventListener('pagehide', this.onPageHide)
    window.removeEventListener('online', this.onOnline)
  }

  private readonly onHide = () => {
    if (document.visibilityState === 'hidden') void this.save()
  }

  private readonly onOnline = () => {
    this.attempts = 0
    void this.save()
  }

  // Safari and pages headed for the back/forward cache can skip visibilitychange on the way
  // out, and a fetch still running at unload is dropped, so the newest map the server has not
  // confirmed (waiting on its pause, or on the wire) is sent again on a request that outlives
  // the page; the server serializes the two. The normal path is left as it is, so a page
  // restored from the cache carries on, and a map the keepalive request cannot carry takes it.
  private readonly onPageHide = () => {
    const next = this.pending ?? this.sending
    if (!next || signedInAs() !== this.userId) return
    if (!rpcKeepalive('set_availability', { event_id: this.eventId, slots: slotRows(next) })) {
      void this.save()
    }
  }
}

const keyOf = (eventId: string, userId: string) => `${eventId} ${userId}`
const keptIn = new WeakMap<QueryClient, Map<string, MyTimes>>()

function myTimes(queryClient: QueryClient, eventId: string, userId: string): MyTimes {
  let kept = keptIn.get(queryClient)
  if (!kept) keptIn.set(queryClient, (kept = new Map()))
  const key = keyOf(eventId, userId)
  let times = kept.get(key)
  if (!times) kept.set(key, (times = new MyTimes(queryClient, eventId, userId, kept)))
  return times
}

/**
 * Local, optimistic copy of the viewer's availability (see `MyTimes`). Until the first paint it
 * mirrors the server rows; every change then shows immediately (the heatmap reads the same cache).
 */
export function useMyAvailability(
  eventId: string,
  userId: string,
  initial: Map<string, PaintLevel>,
) {
  const times = myTimes(useQueryClient(), eventId, userId)
  const { edits, state, rejection } = useSyncExternalStore(times.subscribe, times.get)
  return { value: edits ?? initial, change: times.change, state, rejection, retry: times.save }
}
