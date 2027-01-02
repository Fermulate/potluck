import type * as Api from '@potluck/api'
import type {
  EventGuest,
  GuestSlotRow,
  PlanAvailabilityRow,
  PlanBestSlot,
  PlanEventWithGroup,
  PlanMember,
} from '@potluck/api'
import { setAvailability } from '@potluck/api'
import { t } from '@potluck/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Auth from '@/lib/auth'
import type * as UseEvent from './use-event'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('@/features/shell/use-discard-guard', () => import('@/test/discard-guard'))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof Auth>()),
  signedInAs: () => 'me',
}))
vi.mock('./viewer', () => ({
  useViewer: () => ({ userId: 'me', timeZone: 'UTC', profile: undefined }),
}))
vi.mock('./plan-expenses', () => ({ PlanExpenses: () => null }))
vi.mock('@/features/savings/plan-savings', () => ({
  PlanSavings: () => null,
  StartPlanSavings: () => null,
}))
vi.mock('@/features/savings/use-savings', () => ({ useGroupSavings: () => ({}) }))
vi.mock('./use-event', async (importOriginal) => ({
  ...(await importOriginal<typeof UseEvent>()),
  useEventRealtime: () => {},
}))

const event = {
  id: 'e1',
  group_id: 'g1',
  title: 'Taco night',
  status: 'polling',
} as unknown as PlanEventWithGroup
const poll = {
  ...event,
  emoji: null,
  description: null,
  location: null,
  created_by: 'ben',
  window_start: '2026-06-12',
  window_end: '2026-06-13',
  day_start_minute: 18 * 60,
  day_end_minute: 20 * 60,
  slot_minutes: 30,
  duration_minutes: 60,
  min_attendees: 2,
  timezone: 'UTC',
  rsvp_deadline: null,
  starts_at: null,
  ends_at: null,
  group: { name: 'Supper club', emoji: null, color: null },
} as unknown as PlanEventWithGroup
const people: PlanMember[] = [
  { userId: 'me', role: 'member', displayName: 'Noor', avatarPath: null, deleted: false },
  { userId: 'ben', role: 'owner', displayName: 'Ben', avatarPath: null, deleted: false },
]
const loadEvent = vi.fn<() => Promise<PlanEventWithGroup>>()
const loadMembers = vi.fn<() => Promise<PlanMember[]>>()
const loadAvailability = vi.fn<() => Promise<PlanAvailabilityRow[]>>()
const loadGuests = vi.fn<() => Promise<EventGuest[]>>(async () => [])
const loadGuestSlots = vi.fn<() => Promise<GuestSlotRow[]>>(async () => [])
const bestSlot: PlanBestSlot = {
  starts_at: '2026-06-12T18:00:00+00:00',
  ends_at: '2026-06-12T19:00:00+00:00',
  missing: ['me'],
  score: 1,
  yes_count: 1,
  maybe_count: 0,
}
const loadBest = vi.fn<() => Promise<PlanBestSlot[]>>(async () => [bestSlot])
vi.mock('@potluck/api', async (importOriginal) => {
  const actual = await importOriginal<typeof Api>()
  const fixed = (key: readonly unknown[], data: unknown) => ({
    queryKey: key,
    queryFn: async () => data,
  })
  return {
    ...actual,
    setAvailability: vi.fn(async () => {}),
    guestQueries: {
      ...actual.guestQueries,
      links: (_client: unknown, id: string) => fixed(actual.guestKeys.links(id), []),
      guests: (_client: unknown, id: string) => ({
        queryKey: actual.guestKeys.guests(id),
        queryFn: loadGuests,
      }),
      slots: (_client: unknown, id: string) => ({
        queryKey: actual.guestKeys.slots(id),
        queryFn: loadGuestSlots,
      }),
    },
    planQueries: {
      ...actual.planQueries,
      event: (_client: unknown, id: string) => ({ queryKey: ['event', id], queryFn: loadEvent }),
      members: (_client: unknown, id: string) => ({
        queryKey: ['members', id],
        queryFn: loadMembers,
      }),
      availability: (_client: unknown, id: string) => ({
        queryKey: actual.plansKeys.availability(id),
        queryFn: loadAvailability,
      }),
      requests: (_client: unknown, id: string) => fixed(actual.plansKeys.requests(id), []),
      rsvps: (_client: unknown, id: string) => fixed(actual.plansKeys.rsvps(id), []),
      comments: (_client: unknown, id: string) => fixed(actual.plansKeys.comments(id), []),
      busy: (_client: unknown, userId: string, range: { from: string; to: string }) =>
        fixed(actual.plansKeys.busy(userId, range.from, range.to), []),
      bestSlots: (_client: unknown, id: string) => ({
        queryKey: actual.plansKeys.bestSlots(id),
        queryFn: loadBest,
      }),
    },
  }
})

const { EventPage } = await import('./event-page')

describe('EventPage', () => {
  beforeEach(() => {
    loadEvent.mockReset().mockResolvedValue(event)
    loadMembers.mockReset()
  })

  it('shows an error with a retry when the member list fails, instead of a skeleton', async () => {
    loadMembers
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValue(new Promise<PlanMember[]>(() => {}))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EventPage eventId="e1" />
      </QueryClientProvider>,
    )
    expect(await screen.findByText('Something burned in the kitchen. Try again?')).toBeVisible()
    expect(document.querySelector('[aria-busy]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(loadMembers).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(screen.queryByText('Something burned in the kitchen. Try again?')).toBeNull(),
    )
    expect(document.querySelector('[aria-busy]')).not.toBeNull()
  })

  it('keeps the painter above best times on a phone once the first stroke lands', async () => {
    loadEvent.mockResolvedValue(poll)
    loadMembers.mockResolvedValue(people)
    const bensRow: PlanAvailabilityRow = {
      event_id: 'e1',
      user_id: 'ben',
      slot_start: '2026-06-12T18:00:00+00:00',
      level: 'yes',
    }
    loadAvailability.mockResolvedValue([bensRow])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EventPage eventId="e1" />
      </QueryClientProvider>,
    )
    const painter = await screen.findByRole('heading', { name: 'When are you free?' })
    await screen.findByRole('region', { name: 'Best times' })
    const painterFirst = () => {
      const best = screen.getByRole('region', { name: 'Best times' })
      return Boolean(painter.compareDocumentPosition(best) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
    expect(painterFirst()).toBe(true)

    const [cell] = screen.getAllByRole('gridcell')
    cell!.focus()
    fireEvent.keyDown(cell!, { key: ' ' })
    await waitFor(() => expect(cell).toHaveAttribute('aria-selected', 'true'))
    await waitFor(() => expect(setAvailability).toHaveBeenCalled())
    expect(screen.getByRole('heading', { name: 'When are you free?' })).toBe(painter)
    expect(painterFirst()).toBe(true)
  })

  describe('best times while some answers are not in', () => {
    const at = '2026-06-12T18:00:00+00:00'
    const open = () => {
      loadEvent.mockResolvedValue(poll)
      loadMembers.mockResolvedValue(people)
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <QueryClientProvider client={client}>
          <EventPage eventId="e1" />
        </QueryClientProvider>,
      )
    }
    const bestTimes = () => screen.findByRole('region', { name: t('bestTime.title') })
    const noAnswers = () => screen.queryByText(t('bestTime.noAnswers'))
    beforeEach(() => {
      loadGuests.mockResolvedValue([])
      loadGuestSlots.mockResolvedValue([])
      loadBest.mockResolvedValue([bestSlot])
    })

    it('shows the times it has when the answers themselves fail to load', async () => {
      loadAvailability.mockRejectedValue(new Error('offline'))
      open()
      expect(await bestTimes()).toBeVisible()
      expect(screen.getByRole('alert')).toBeVisible()
      expect(noAnswers()).toBeNull()
    })

    it('leaves it to the failed answers to say so when there is no time to show', async () => {
      loadAvailability.mockRejectedValue(new Error('offline'))
      loadBest.mockResolvedValue([])
      open()
      expect(await screen.findByRole('alert')).toBeVisible()
      await waitFor(() => expect(document.querySelector('[aria-busy]')).toBeNull())
      expect(noAnswers()).toBeNull()
    })

    it('counts guests when only they answered, also before their times are in', async () => {
      loadAvailability.mockResolvedValue([])
      let arrive: (rows: GuestSlotRow[]) => void = () => {}
      loadGuestSlots.mockReturnValue(new Promise((resolve) => (arrive = resolve)))
      open()
      expect(await bestTimes()).toBeVisible()
      expect(noAnswers()).toBeNull()
      await act(async () =>
        arrive([{ guest_id: 'g-ana', event_id: 'e1', slot_start: at, level: 'yes' }]),
      )
      expect(await bestTimes()).toBeVisible()
      expect(noAnswers()).toBeNull()
    })

    it('says so when the times of guests fail and could be the only ones', async () => {
      loadAvailability.mockResolvedValue([])
      loadBest.mockResolvedValue([])
      loadGuestSlots.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
      open()
      const alert = await screen.findByRole('alert')
      expect(noAnswers()).toBeNull()
      fireEvent.click(within(alert).getByRole('button', { name: t('common.retry') }))
      expect(await screen.findByText(t('bestTime.noAnswers'))).toBeVisible()
    })
  })

  it('counts guests in the heatmap, tagged, and lists them on the plan', async () => {
    loadEvent.mockResolvedValue(poll)
    loadMembers.mockResolvedValue(people)
    const at = '2026-06-12T18:00:00+00:00'
    loadAvailability.mockResolvedValue([
      { event_id: 'e1', user_id: 'me', slot_start: at, level: 'yes' },
      { event_id: 'e1', user_id: 'ben', slot_start: at, level: 'yes' },
    ])
    loadGuests.mockResolvedValue([
      { id: 'g-ana', link_id: 'l1', display_name: 'Ana', created_at: '2026-06-01T00:00:00Z' },
    ])
    loadGuestSlots.mockResolvedValue([
      { guest_id: 'g-ana', event_id: 'e1', slot_start: at, level: 'maybe' },
    ])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EventPage eventId="e1" />
      </QueryClientProvider>,
    )

    const grid = await screen.findByRole('grid', { name: "Everyone's availability for Taco night" })
    const cell = grid.querySelector<HTMLElement>('[data-slot="2026-06-12T18:00:00.000Z"]')!
    await waitFor(() => expect(cell).toHaveAccessibleName(/2 free, 1 maybe/))
    fireEvent.focus(cell)
    expect(screen.getByText(/Maybe: Ana \(guest\)/)).toBeInTheDocument()
    expect(screen.getByText('3 of 3 free')).toBeInTheDocument()
    expect(screen.getAllByText('1 guest answered').length).toBeGreaterThan(0)
  })

  it('keeps the record of who answered as a guest once the plan is scheduled', async () => {
    loadEvent.mockResolvedValue({
      ...poll,
      status: 'scheduled',
      starts_at: '2026-06-12T18:00:00+00:00',
      ends_at: '2026-06-12T19:00:00+00:00',
    } as PlanEventWithGroup)
    loadMembers.mockResolvedValue(people)
    loadAvailability.mockResolvedValue([])
    loadGuests.mockResolvedValue([
      { id: 'g-ana', link_id: 'l1', display_name: 'Ana', created_at: '2026-06-01T00:00:00Z' },
    ])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EventPage eventId="e1" />
      </QueryClientProvider>,
    )
    expect(await screen.findByText('1 guest answered')).toBeVisible()
    expect(screen.getByText('Ana')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Remove Ana' })).toBeNull()
  })

  it('says where a scheduled plan is once', async () => {
    loadEvent.mockResolvedValue({
      ...poll,
      status: 'scheduled',
      location: "Maya's place",
      starts_at: '2026-06-12T18:00:00+00:00',
      ends_at: '2026-06-12T19:00:00+00:00',
    } as PlanEventWithGroup)
    loadMembers.mockResolvedValue(people)
    loadAvailability.mockResolvedValue([])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <EventPage eventId="e1" />
      </QueryClientProvider>,
    )
    expect(await screen.findByText("Maya's place")).toBeVisible()
    expect(screen.getAllByText("Maya's place")).toHaveLength(1)
    expect(screen.getAllByText('Organized by Ben').length).toBeGreaterThan(0)
  })
})
