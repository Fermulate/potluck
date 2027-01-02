import type * as AuthModule from '@/lib/auth'
import { planQueries } from '@potluck/api'
import { t } from '@potluck/i18n'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VIEWER } from '@/test/fixtures'
import { viewerProfile } from '@/test/plan-fixtures'
import { renderWithProviders } from '@/test/render'
import { db, resetDb } from '@/test/supabase'
import { PlansPage } from './plans-page'

vi.mock('@/lib/supabase', () => import('@/test/supabase'))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  useUserId: () => VIEWER,
}))

const DAY = 86_400_000
const at = (days: number, hours = 0) => new Date(Date.now() + days * DAY + hours * 3_600_000)

function item(overrides: Record<string, unknown>) {
  return {
    event_id: 'ev',
    group_id: 'g-hike',
    group_name: 'Hike crew',
    group_emoji: '🥾',
    group_color: 'olive',
    title: 'Plan',
    emoji: null,
    status: 'polling',
    starts_at: null,
    ends_at: null,
    window_start: '2026-11-10',
    window_end: '2026-11-12',
    location: null,
    going_count: 0,
    availability_requested: false,
    availability_submitted: false,
    my_rsvp: null,
    rsvp_deadline: null,
    timezone: 'UTC',
    ...overrides,
  }
}

const timeline = [
  item({ event_id: 'ev-poll', title: 'Taco night', emoji: '🌮' }),
  item({
    event_id: 'ev-wait',
    title: 'Board games',
    group_id: 'g-flat',
    group_name: 'Flat 4B',
    group_emoji: '🏠',
    availability_submitted: true,
  }),
  item({
    event_id: 'ev-hike',
    title: 'Sunset hike',
    status: 'scheduled',
    starts_at: at(3).toISOString(),
    ends_at: at(3, 2).toISOString(),
    location: 'Twin Peaks',
  }),
  item({
    event_id: 'ev-brunch',
    title: 'Brunch',
    status: 'scheduled',
    starts_at: at(4).toISOString(),
    ends_at: at(4, 2).toISOString(),
    my_rsvp: 'going',
    going_count: 3,
  }),
  item({
    event_id: 'ev-ended',
    title: 'Pub quiz',
    status: 'scheduled',
    starts_at: at(-1, -3).toISOString(),
    ends_at: at(-1, -1).toISOString(),
    my_rsvp: 'going',
  }),
]

function seed(items = timeline, past = true) {
  const fake = resetDb({
    tables: {
      profiles: [viewerProfile],
      groups: [
        {
          id: 'g-hike',
          name: 'Hike crew',
          emoji: '🥾',
          is_direct: false,
          archived_at: null,
          group_members: [{ count: 4 }],
        },
        {
          id: 'g-flat',
          name: 'Flat 4B',
          emoji: '🏠',
          is_direct: false,
          archived_at: null,
          group_members: [{ count: 2 }],
        },
      ],
      events: past
        ? [
            {
              id: 'ev-old',
              group_id: 'g-hike',
              title: 'Picnic',
              status: 'done',
              starts_at: at(-30).toISOString(),
              ends_at: at(-30, 3).toISOString(),
              window_start: '2026-10-01',
              window_end: '2026-10-03',
              group: { name: 'Hike crew', emoji: '🥾', color: 'olive' },
            },
          ]
        : [],
    },
  })
  fake.respond('rpc:my_timeline', { data: items })
}

function section(name: string) {
  return screen.getByRole('heading', { name: new RegExp(`^${name}`) }).closest('section')!
}

describe('PlansPage', () => {
  beforeEach(() => seed())

  it('sorts plans into polls to answer, coming up, waiting and past', async () => {
    renderWithProviders(<PlansPage />, { path: '/plans' })
    const poll = await screen.findByRole('link', { name: /Taco night/ })
    expect(poll).toHaveAttribute('href', '/plans/ev-poll')
    expect(within(poll).getByText(t('events.card.addTimes'))).toBeInTheDocument()

    const upcoming = section(t('events.sections.upcoming'))
    expect(within(upcoming).getByRole('link', { name: /Sunset hike/ })).toHaveTextContent(
      t('timeline.needsRsvp'),
    )
    expect(within(upcoming).getByRole('link', { name: /Brunch/ })).toHaveTextContent(
      t('events.card.going', { count: 3 }),
    )
    expect(within(upcoming).getByText(/Twin Peaks/)).toBeInTheDocument()

    expect(
      within(section(t('events.sections.waiting'))).getByRole('link', { name: /Board games/ }),
    ).toHaveTextContent(t('timeline.polling'))

    const past = section(t('events.sections.past'))
    await within(past).findByRole('link', { name: /Picnic/ })
    expect(
      within(past)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([expect.stringContaining('Pub quiz'), expect.stringContaining('Picnic')])
    expect(db().rpcArgs('my_timeline')).toHaveLength(1)
  })

  it('filters by group and starts new plans in it', async () => {
    renderWithProviders(<PlansPage />, { path: '/plans' })
    const filters = await screen.findByRole('group', { name: t('events.filters.label') })
    fireEvent.click(within(filters).getByRole('button', { name: /Flat 4B/ }))

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /Taco night/ })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('link', { name: /Board games/ })).toBeInTheDocument()
    expect(screen.getByText(t('timeline.empty.body'))).toBeInTheDocument()
    expect(screen.getByRole('link', { name: t('events.new') })).toHaveAttribute(
      'href',
      '/new/plan?groupId=g-flat',
    )

    fireEvent.click(within(filters).getByRole('button', { name: /Flat 4B/ }))
    expect(await screen.findByRole('link', { name: /Taco night/ })).toBeInTheDocument()
  })

  it('invites you to plan something when the calendar is empty', async () => {
    seed([], false)
    renderWithProviders(<PlansPage />, { path: '/plans' })
    expect(await screen.findByText(t('empty.plans.title'))).toBeInTheDocument()
    // One button, in the empty state: the header's steps aside.
    const links = screen.getAllByRole('link', { name: t('events.new') })
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/new/plan')
  })

  it('does not call the calendar empty while past plans are on their way', async () => {
    seed([], true)
    const real = planQueries.past
    let arrive = () => {}
    const held = new Promise<void>((resolve) => (arrive = resolve))
    const spy = vi.spyOn(planQueries, 'past').mockImplementation((client, before) => {
      const options = real(client, before)
      const load = options.queryFn as (context: unknown) => unknown
      return { ...options, queryFn: async (ctx: unknown) => held.then(() => load(ctx)) } as never
    })
    renderWithProviders(<PlansPage />, { path: '/plans' })
    await screen.findByRole('group', { name: t('events.filters.label') })
    await waitFor(() => expect(db().rpcArgs('my_timeline')).toHaveLength(1))
    await act(async () => {})
    expect(screen.queryByText(t('empty.plans.title'))).toBeNull()
    arrive()
    expect(await screen.findByRole('link', { name: /Picnic/ })).toBeVisible()
    spy.mockRestore()
  })

  it('has no section for past plans before there are any', async () => {
    seed([timeline[0]!], false)
    renderWithProviders(<PlansPage />, { path: '/plans' })
    await screen.findByRole('link', { name: /Taco night/ })
    expect(screen.queryByRole('heading', { name: t('events.sections.past') })).toBeNull()
  })

  it('keeps plans that were called off, with or without a time', async () => {
    seed([], false)
    // The ones with a time are read first, then polls called off before they had one.
    db().respond(
      'from:events',
      { data: [] },
      {
        data: [
          {
            id: 'ev-off',
            group_id: 'g-hike',
            title: 'Kayaking',
            status: 'cancelled',
            starts_at: null,
            window_start: at(9).toISOString().slice(0, 10),
            window_end: at(9).toISOString().slice(0, 10),
          },
        ],
      },
    )
    renderWithProviders(<PlansPage />, { path: '/plans' })
    expect(await screen.findByRole('link', { name: /Kayaking/ })).toHaveTextContent(
      t('events.status.cancelled'),
    )
  })

  it('says so when plans cannot load, and tries again', async () => {
    resetDb({ tables: { profiles: [viewerProfile], groups: [], events: [] } }).respond(
      'rpc:my_timeline',
      { error: { message: 'boom happened' } },
      { data: timeline },
    )
    renderWithProviders(<PlansPage />, { path: '/plans' })
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.generic'))
    expect(screen.queryByText(t('empty.plans.title'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('common.retry') }))
    expect(await screen.findByRole('link', { name: /Taco night/ })).toBeInTheDocument()
  })
})
