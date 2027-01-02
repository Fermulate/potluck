import type * as Api from '@potluck/api'
import type * as Auth from '@/lib/auth'
import { PlanError, plansKeys, type PlanAvailabilityRow } from '@potluck/api'
import { toast } from '@potluck/ui'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaintLevel } from '@/features/availability/grid'

type Deferred = { resolve: () => void; reject: (error: unknown) => void }
const calls: { slots: { slot_start: string; level: PaintLevel }[]; deferred: Deferred }[] = []
const setAvailability = vi.fn(
  (_client: unknown, _eventId: string, slots: { slot_start: string; level: PaintLevel }[]) =>
    new Promise<number>((resolve, reject) => {
      calls.push({ slots, deferred: { resolve: () => resolve(slots.length), reject } })
    }),
)
vi.mock('@potluck/api', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  setAvailability: (...args: unknown[]) =>
    setAvailability(...(args as Parameters<typeof setAvailability>)),
}))
let signedIn: string | null = 'me'
vi.mock('@potluck/ui', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof Auth>()),
  accessToken: () => 'session-token',
  signedInAs: () => signedIn,
}))
vi.mock('@/lib/supabase', () => import('@/test/supabase'))

const { useMyAvailability } = await import('./my-availability')

const EVENT = 'e1'
const slotA = '2026-06-12T18:00:00.000Z'
const slotB = '2026-06-12T18:30:00.000Z'
const map = (...entries: [string, PaintLevel][]) => new Map<string, PaintLevel>(entries)

let client: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
)
const cached = () =>
  (client.getQueryData<PlanAvailabilityRow[]>(plansKeys.availability(EVENT)) ?? [])
    .filter((r) => r.user_id === 'me')
    .map((r) => r.slot_start)
    .sort()

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useMyAvailability', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    calls.length = 0
    signedIn = 'me'
    setAvailability.mockClear()
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData<PlanAvailabilityRow[]>(plansKeys.availability(EVENT), [
      { event_id: EVENT, user_id: 'ben', slot_start: slotA, level: 'yes' },
    ])
  })
  afterEach(async () => {
    // Unsent times outlive the screen on purpose, so let go of this test's before the next one.
    cleanup()
    signedIn = 'somebody else'
    for (const call of calls) call.deferred.resolve()
    await flush()
    window.dispatchEvent(new Event('online'))
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends one save at a time and ends on the latest map', async () => {
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })

    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    expect(calls).toHaveLength(1)
    expect(result.current.state).toBe('saving')

    // Paint again while the first save is still on the wire.
    act(() => result.current.change(map([slotA, 'yes'], [slotB, 'maybe'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    expect(calls).toHaveLength(1)

    calls[0]!.deferred.resolve()
    await flush()
    expect(result.current.state).toBe('saving')
    expect(calls).toHaveLength(2)
    expect(calls[1]!.slots.map((s) => s.slot_start)).toEqual([slotA, slotB])

    calls[1]!.deferred.resolve()
    await flush()
    expect(result.current.state).toBe('saved')
    expect(cached()).toEqual([slotA, slotB])
    expect(
      client
        .getQueryData<PlanAvailabilityRow[]>(plansKeys.availability(EVENT))!
        .some((r) => r.user_id === 'ben'),
    ).toBe(true)
  })

  it('restores the saved map to the cache after another refetch dropped it', async () => {
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()

    // A Realtime refetch for someone else lands with the server not yet holding my rows.
    client.setQueryData<PlanAvailabilityRow[]>(plansKeys.availability(EVENT), [
      { event_id: EVENT, user_id: 'ben', slot_start: slotB, level: 'maybe' },
    ])
    expect(cached()).toEqual([])

    calls[0]!.deferred.resolve()
    await flush()
    expect(cached()).toEqual([slotA])
  })

  it('retries a failed save with backoff and keeps the map until it lands', async () => {
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()

    calls[0]!.deferred.reject(new Error('offline'))
    await flush()
    expect(result.current.state).toBe('error')
    expect(calls).toHaveLength(1)

    act(() => vi.advanceTimersByTime(1_000))
    await flush()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.slots.map((s) => s.slot_start)).toEqual([slotA])

    calls[1]!.deferred.reject(new Error('offline'))
    await flush()
    act(() => vi.advanceTimersByTime(1_000))
    await flush()
    expect(calls).toHaveLength(2)
    act(() => vi.advanceTimersByTime(1_000))
    await flush()
    expect(calls).toHaveLength(3)

    calls[2]!.deferred.resolve()
    await flush()
    expect(result.current.state).toBe('saved')
    expect(cached()).toEqual([slotA])
  })

  it('gives up after a few attempts and says so', async () => {
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    for (let i = 0; i < 4; i++) {
      calls[i]!.deferred.reject(new Error('offline'))
      await flush()
      expect(result.current.state).toBe(i < 3 ? 'error' : 'failed')
      act(() => vi.advanceTimersByTime(10_000))
      await flush()
    }
    expect(calls).toHaveLength(4)
    expect(result.current.state).toBe('failed')

    await act(async () => {
      void result.current.retry()
    })
    await flush()
    expect(calls).toHaveLength(5)
    expect(calls[4]!.slots.map((s) => s.slot_start)).toEqual([slotA])
    calls[4]!.deferred.resolve()
    await flush()
    expect(result.current.state).toBe('saved')
  })

  it('drops the map and refetches when the server rejects the save outright', async () => {
    client.setQueryData(plansKeys.event(EVENT), { id: EVENT, status: 'polling' })
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    expect(cached()).toEqual([slotA])

    calls[0]!.deferred.reject(new PlanError('event_not_polling'))
    await flush()
    expect(result.current.state).toBe('rejected')
    expect(result.current.rejection).toBe('This plan is no longer collecting times.')
    expect([...result.current.value.keys()]).toEqual([])
    expect(client.getQueryState(plansKeys.event(EVENT))?.isInvalidated).toBe(true)
    expect(client.getQueryState(plansKeys.availability(EVENT))?.isInvalidated).toBe(true)

    act(() => vi.advanceTimersByTime(60_000))
    await flush()
    expect(calls).toHaveLength(1)
  })

  it('still retries a plan error the server did not raise on purpose', async () => {
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    calls[0]!.deferred.reject(new PlanError('TypeError: Failed to fetch'))
    await flush()
    expect(result.current.state).toBe('error')
    act(() => vi.advanceTimersByTime(1_000))
    await flush()
    expect(calls).toHaveLength(2)
  })

  it.each(['on screen', 'after leaving the plan'])(
    'waits for the connection without a word of failure, %s',
    async (where) => {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      const failed = vi.mocked(toast.error).mockClear()
      const { result, unmount } = renderHook(() => useMyAvailability(EVENT, 'me', map()), {
        wrapper,
      })
      act(() => result.current.change(map([slotA, 'yes'])))
      act(() => vi.advanceTimersByTime(60_000))
      await flush()
      expect(result.current.state).toBe('offline')
      expect(calls).toHaveLength(0)
      if (where !== 'on screen') unmount()

      online.mockReturnValue(true)
      act(() => {
        window.dispatchEvent(new Event('online'))
      })
      await flush()
      expect(calls.map((c) => c.slots)).toEqual([[{ slot_start: slotA, level: 'yes' }]])
      expect(failed).not.toHaveBeenCalled()
      online.mockRestore()
    },
  )

  describe('left offline with times unsent', () => {
    let online: ReturnType<typeof vi.spyOn>
    const comeBack = () => {
      online.mockReturnValue(true)
      act(() => {
        window.dispatchEvent(new Event('online'))
      })
      return flush()
    }
    const open = (userId = 'me') =>
      renderHook(() => useMyAvailability(EVENT, userId, map()), { wrapper })

    beforeEach(async () => {
      online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      const { result, unmount } = open()
      act(() => result.current.change(map([slotA, 'yes'])))
      unmount()
      await flush()
    })
    afterEach(() => online.mockRestore())

    it('shows them on coming back, and only ever sends the newest', async () => {
      const { result } = open()
      expect([...result.current.value.keys()]).toEqual([slotA])
      expect(result.current.state).toBe('offline')
      act(() => result.current.change(map([slotA, 'yes'], [slotB, 'maybe'])))
      await comeBack()
      expect(calls.map((c) => c.slots.map((s) => s.slot_start))).toEqual([[slotA, slotB]])
      calls[0]!.deferred.resolve()
      await flush()
      act(() => vi.advanceTimersByTime(60_000))
      await flush()
      expect(calls).toHaveLength(1)
      expect(result.current.state).toBe('saved')
      expect(cached()).toEqual([slotA, slotB])
    })

    it('leaves the next visit to load everyone when the plan is no longer cached', async () => {
      const queryKey = plansKeys.availability(EVENT)
      client.removeQueries({ queryKey })
      await comeBack()
      calls[0]!.deferred.resolve()
      await flush()
      const everyone: PlanAvailabilityRow[] = [
        { event_id: EVENT, user_id: 'ben', slot_start: slotA, level: 'yes' },
        { event_id: EVENT, user_id: 'me', slot_start: slotA, level: 'yes' },
      ]
      const visit = client.fetchQuery({
        queryKey,
        queryFn: async () => everyone,
        staleTime: 30_000,
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(await visit).toEqual(everyone)
    })

    it('never sends them for somebody else who signs in', async () => {
      signedIn = 'ben'
      await comeBack()
      expect(calls).toHaveLength(0)
      // Nor later, and they are gone rather than waiting.
      signedIn = 'me'
      expect([...open().result.current.value.keys()]).toEqual([])
      await comeBack()
      expect(calls).toHaveLength(0)
    })

    it('holds them while nobody is signed in', async () => {
      signedIn = null
      await comeBack()
      expect(calls).toHaveLength(0)
      signedIn = 'me'
      await comeBack()
      expect(calls.map((c) => c.slots.map((s) => s.slot_start))).toEqual([[slotA]])
    })
  })

  it('sends a paint still waiting on the pause when the painter unmounts', async () => {
    const { result, unmount } = renderHook(() => useMyAvailability(EVENT, 'me', map()), {
      wrapper,
    })
    act(() => result.current.change(map([slotA, 'yes'])))
    unmount()
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.slots).toEqual([{ slot_start: slotA, level: 'yes' }])
    act(() => vi.advanceTimersByTime(5_000))
    expect(calls).toHaveLength(1)
  })

  it('still sends the newest paint after unmounting behind a save on the wire', async () => {
    const { result, unmount } = renderHook(() => useMyAvailability(EVENT, 'me', map()), {
      wrapper,
    })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    act(() => result.current.change(map([slotA, 'yes'], [slotB, 'maybe'])))
    unmount()
    await flush()
    expect(calls).toHaveLength(1)

    calls[0]!.deferred.resolve()
    await flush()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.slots.map((s) => s.slot_start)).toEqual([slotA, slotB])
  })

  it('sends a waiting paint when the tab is hidden', async () => {
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    hidden.mockRestore()
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.slots).toEqual([{ slot_start: slotA, level: 'yes' }])
  })

  function keepaliveSends(fetchMock: ReturnType<typeof vi.fn>) {
    return fetchMock.mock.calls.map(([url, init]) => ({
      url,
      keepalive: (init as RequestInit).keepalive,
      body: JSON.parse((init as RequestInit).body as string) as unknown,
    }))
  }

  it('sends a paint still waiting on its pause past the page when it is left', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('1')))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'])))
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(keepaliveSends(fetchMock)).toEqual([
      {
        url: 'https://db.test/rest/v1/rpc/set_availability',
        keepalive: true,
        body: { event_id: EVENT, slots: [{ slot_start: slotA, level: 'yes' }] },
      },
    ])
    expect(calls).toHaveLength(0)

    // Back from the cache, the ordinary save still runs its course.
    act(() => vi.advanceTimersByTime(700))
    await flush()
    expect(calls).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends the paint on the wire again past the page when it is left', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('1')))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    act(() => result.current.change(map([slotA, 'yes'], [slotB, 'maybe'])))
    act(() => vi.advanceTimersByTime(700))
    await flush()
    expect(calls).toHaveLength(1)
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(keepaliveSends(fetchMock).map((s) => s.body)).toEqual([
      {
        event_id: EVENT,
        slots: [
          { slot_start: slotA, level: 'yes' },
          { slot_start: slotB, level: 'maybe' },
        ],
      },
    ])

    calls[0]!.deferred.resolve()
    await flush()
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends a paint too big for a keepalive request through the client instead', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('1')))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useMyAvailability(EVENT, 'me', map()), { wrapper })
    const month = map(
      ...Array.from({ length: 1_200 }, (_, i): [string, PaintLevel] => [
        new Date(Date.UTC(2026, 5, 1, 0, 30 * i)).toISOString(),
        'yes',
      ]),
    )
    act(() => result.current.change(month))
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.slots).toHaveLength(1_200)
  })

  it('mirrors the server rows until the first paint, then keeps the edits', async () => {
    const { result, rerender } = renderHook(
      ({ initial }: { initial: Map<string, PaintLevel> }) =>
        useMyAvailability(EVENT, 'me', initial),
      { wrapper, initialProps: { initial: map() } },
    )
    expect([...result.current.value.keys()]).toEqual([])

    rerender({ initial: map([slotA, 'yes']) })
    expect([...result.current.value.keys()]).toEqual([slotA])

    act(() => result.current.change(map([slotB, 'maybe'])))
    rerender({ initial: map([slotA, 'yes']) })
    expect([...result.current.value.keys()]).toEqual([slotB])
  })
})
