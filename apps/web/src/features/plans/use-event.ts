import { guestKeys, plansKeys, setAvailability, type PlanAvailabilityRow } from '@potluck/api'
import { t } from '@potluck/i18n'
import { toast } from '@potluck/ui'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useBatchedInvalidate, useRealtime } from '@/lib/realtime'
import { rpcKeepalive } from '@/lib/rpc-keepalive'
import { supabase } from '@/lib/supabase'
import { slotKey, type PaintLevel } from '@/features/availability/grid'
import { planErrorCode, planErrorMessage } from './format'

/**
 * Live updates for one event: availability and guest answers (the heatmap), the event row (locked, cancelled),
 * RSVPs, and new comments (via the group's activity feed, since comments are not published
 * themselves). Invalidations are batched so a burst of rows refetches once. Everything is
 * refetched when the channel joins, since a change made while it was joining is never sent.
 */
export function useEventRealtime(eventId: string, groupId: string | undefined) {
  const bump = useBatchedInvalidate()
  useRealtime(
    groupId ? `plan:${eventId}` : null,
    [
      { table: 'availability', filter: `event_id=eq.${eventId}` },
      { table: 'event_guest_availability', filter: `event_id=eq.${eventId}` },
      { table: 'events', filter: `id=eq.${eventId}` },
      { table: 'event_rsvps', filter: `event_id=eq.${eventId}` },
      { table: 'activity', event: 'INSERT', filter: `group_id=eq.${groupId}` },
    ],
    (payload) => {
      switch (payload.table) {
        case 'availability':
          bump(
            plansKeys.availability(eventId),
            plansKeys.bestSlots(eventId),
            plansKeys.requests(eventId),
          )
          break
        case 'event_guest_availability':
          // A guest answered, edited or was removed: their name, slots and link usage.
          bump(
            guestKeys.slots(eventId),
            guestKeys.guests(eventId),
            guestKeys.links(eventId),
            plansKeys.bestSlots(eventId),
          )
          break
        case 'events':
          if (groupId) {
            bump(
              plansKeys.event(eventId),
              plansKeys.timelineAll(),
              plansKeys.past(),
              plansKeys.groupEvents(groupId),
            )
          }
          break
        case 'event_rsvps':
          bump(plansKeys.rsvps(eventId))
          break
        case 'activity': {
          const row = payload.new as { verb?: string; data?: { event_id?: string } }
          if (row.verb === 'comment.created' && row.data?.event_id === eventId) {
            bump(plansKeys.comments(eventId))
          }
          if (row.verb === 'availability.requested') bump(plansKeys.requests(eventId))
        }
      }
    },
    // Someone may have painted or answered while this page was still joining.
    () => {
      bump(
        plansKeys.availability(eventId),
        plansKeys.bestSlots(eventId),
        plansKeys.requests(eventId),
        guestKeys.slots(eventId),
        guestKeys.guests(eventId),
        guestKeys.links(eventId),
        plansKeys.event(eventId),
        plansKeys.rsvps(eventId),
        plansKeys.comments(eventId),
      )
    },
  )
}

export type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'error' | 'failed' | 'rejected'

function writeCache(
  queryClient: QueryClient,
  eventId: string,
  userId: string,
  value: ReadonlyMap<string, PaintLevel>,
) {
  queryClient.setQueryData<PlanAvailabilityRow[]>(plansKeys.availability(eventId), (rows) => [
    ...(rows ?? []).filter((r) => r.user_id !== userId),
    ...[...value].map(([slot, level]) => ({
      event_id: eventId,
      user_id: userId,
      slot_start: slot,
      level,
    })),
  ])
}

/** The viewer's painted slots from the server rows. */
export function mySlots(rows: readonly PlanAvailabilityRow[], userId: string) {
  const map = new Map<string, PaintLevel>()
  for (const r of rows) if (r.user_id === userId) map.set(slotKey(r.slot_start), r.level)
  return map
}

const RETRIES = 3
const RETRY_DELAY = 1_000

function slotRows(value: ReadonlyMap<string, PaintLevel>) {
  return [...value].map(([slot_start, level]) => ({ slot_start, level }))
}

/**
 * Local, optimistic copy of the viewer's availability. Until the first paint it mirrors the
 * server rows; every change then shows immediately (the heatmap reads the same cache) and is
 * saved after a short pause. Saves run one at a time so the server always ends on the latest
 * map; offline it waits for the connection, and a save that fails for a passing reason is
 * retried with backoff, then marked failed,
 * while one the server rejects outright (poll closed, not a member, bad slots) is dropped and
 * the server state refetched. A pending save is flushed when the owner unmounts or the tab is
 * hidden, so mount this where it outlives the painter; when the page is left, the newest unsaved
 * map goes out on a keepalive request, since the client's own fetch dies with the page.
 */
export function useMyAvailability(
  eventId: string,
  userId: string,
  initial: Map<string, PaintLevel>,
) {
  const queryClient = useQueryClient()
  const [edits, setEdits] = useState<Map<string, PaintLevel> | null>(null)
  const value = edits ?? initial
  const [state, setState] = useState<SaveState>('idle')
  const [rejection, setRejection] = useState<string | null>(null)
  const pending = useRef<Map<string, PaintLevel> | null>(null)
  const inFlight = useRef<Promise<boolean> | null>(null)
  const sending = useRef<Map<string, PaintLevel> | null>(null)
  const attempts = useRef(0)
  const timer = useRef<number | undefined>(undefined)

  const saveRef = useRef<() => Promise<void>>(() => Promise.resolve())
  const save = useCallback(async () => {
    window.clearTimeout(timer.current)
    timer.current = undefined
    if (inFlight.current) return
    const next = pending.current
    if (!next) return
    if (!navigator.onLine) {
      setState('offline')
      return
    }
    pending.current = null
    setState('saving')
    inFlight.current = (async () => {
      try {
        sending.current = next
        await setAvailability(supabase, eventId, slotRows(next))
        attempts.current = 0
        if (!pending.current) {
          writeCache(queryClient, eventId, userId, next)
          setState('saved')
        }
        void queryClient.invalidateQueries({ queryKey: plansKeys.bestSlots(eventId) })
        void queryClient.invalidateQueries({ queryKey: plansKeys.requests(eventId) })
        void queryClient.invalidateQueries({ queryKey: plansKeys.timelineAll() })
        return true
      } catch (error) {
        if (planErrorCode(error)) {
          window.clearTimeout(timer.current)
          timer.current = undefined
          pending.current = null
          setEdits(null)
          setRejection(planErrorMessage(error))
          setState('rejected')
          toast.error(planErrorMessage(error), { id: `availability-${eventId}` })
          void queryClient.invalidateQueries({ queryKey: plansKeys.event(eventId) })
          void queryClient.invalidateQueries({ queryKey: plansKeys.availability(eventId) })
          return false
        }
        // Keep the failed copy unless something newer is already waiting.
        if (!pending.current) pending.current = next
        const willRetry = timer.current !== undefined || attempts.current < RETRIES
        setState(!navigator.onLine ? 'offline' : willRetry ? 'error' : 'failed')
        // The line under the grid tells of a save being tried again; only giving up is worth
        // interrupting for.
        if (!willRetry && navigator.onLine) {
          toast.error(t('events.errors.saveGaveUp'), {
            id: `availability-${eventId}`,
            action: { label: t('common.retry'), onClick: () => void saveRef.current() },
          })
        }
        if (timer.current === undefined && attempts.current < RETRIES) {
          attempts.current += 1
          timer.current = window.setTimeout(
            () => void saveRef.current(),
            RETRY_DELAY * 2 ** (attempts.current - 1),
          )
        }
        return false
      } finally {
        inFlight.current = null
        sending.current = null
      }
    })()
    const saved = await inFlight.current
    if (saved && pending.current && !timer.current) await saveRef.current()
  }, [eventId, userId, queryClient])

  useEffect(() => {
    saveRef.current = save
  }, [save])

  const change = useCallback(
    (next: Map<string, PaintLevel>) => {
      setEdits(next)
      writeCache(queryClient, eventId, userId, next)
      pending.current = next
      attempts.current = 0
      setRejection(null)
      setState('saving')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void save(), 700)
    },
    [eventId, userId, queryClient, save],
  )

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void save()
    }
    // Safari and pages headed for the back/forward cache can skip visibilitychange on the way
    // out, and a fetch still running at unload is dropped, so the newest map the server has not
    // confirmed (waiting on its pause, or on the wire) is sent again on a request that outlives
    // the page; the server serializes the two. The normal path is left as it is, so a page
    // restored from the cache carries on, and a map the keepalive request cannot carry takes it.
    const onPageHide = () => {
      const next = pending.current ?? sending.current
      if (!next) return
      if (!rpcKeepalive('set_availability', { event_id: eventId, slots: slotRows(next) })) {
        void save()
      }
    }
    const onOnline = () => {
      attempts.current = 0
      void save()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('online', onOnline)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('online', onOnline)
      void save()
      // Left while offline: these times still go out once the connection is back.
      if (pending.current && !navigator.onLine) {
        window.addEventListener('online', onOnline, { once: true })
      }
    }
  }, [save, eventId])

  return { value, change, state, rejection, retry: save }
}
