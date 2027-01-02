import type * as AuthModule from '@/lib/auth'
import type * as ApiModule from '@potluck/api'
import { groupKeys, planQueries } from '@potluck/api'
import { t } from '@potluck/i18n'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VIEWER } from '@/test/fixtures'
import { viewerProfile } from '@/test/plan-fixtures'
import { renderWithProviders } from '@/test/render'
import { db, resetDb, rowsOf, supabase } from '@/test/supabase'
import { HomeDashboard } from './home-dashboard'

vi.mock('@/lib/supabase', () => import('@/test/supabase'))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  useUserId: () => VIEWER,
}))

// The list of every group can be made to answer late: set `myGroupsGate` and resolve it later.
let myGroupsGate: Promise<void> | null = null
vi.mock('@potluck/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>()
  const myGroupsQueryOptions: typeof actual.myGroupsQueryOptions = (client, viewerId) => ({
    ...actual.myGroupsQueryOptions(client, viewerId),
    queryFn: async () => {
      await myGroupsGate
      return actual.fetchMyGroups(client, viewerId)
    },
  })
  return { ...actual, myGroupsQueryOptions }
})

const DAY = 86_400_000
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString()

const timeline = [
  {
    event_id: 'ev-poll',
    group_id: 'g-hike',
    group_name: 'Hike crew',
    group_emoji: '🥾',
    title: 'Taco night',
    emoji: '🌮',
    status: 'polling',
    window_start: '2026-11-10',
    window_end: '2026-11-12',
    availability_submitted: false,
    availability_requested: true,
  },
  {
    event_id: 'ev-hike',
    group_id: 'g-hike',
    group_name: 'Hike crew',
    group_emoji: '🥾',
    title: 'Sunset hike',
    emoji: null,
    status: 'scheduled',
    starts_at: at(2),
    ends_at: at(2.1),
    window_start: '2026-11-10',
    window_end: '2026-11-12',
    my_rsvp: null,
    going_count: 2,
  },
]

const groupRows = [
  {
    id: 'g-hike',
    name: 'Hike crew',
    emoji: '🥾',
    currency: 'USD',
    is_direct: false,
    archived_at: null,
    group_members: [{ count: 4 }],
  },
  {
    id: 'g-flat',
    name: 'Flat 4B',
    emoji: null,
    currency: 'USD',
    is_direct: false,
    archived_at: null,
    group_members: [{ count: 2 }],
  },
  {
    id: 'g-paris',
    name: 'Paris',
    emoji: '🥐',
    currency: 'EUR',
    is_direct: false,
    archived_at: null,
    group_members: [{ count: 3 }],
  },
  {
    id: 'g-london',
    name: 'London',
    emoji: null,
    currency: 'GBP',
    is_direct: false,
    archived_at: null,
    group_members: [{ count: 2 }],
  },
  {
    id: 'g-jules',
    name: 'Direct',
    emoji: null,
    currency: 'USD',
    is_direct: true,
    archived_at: null,
    group_members: [
      { profiles: { id: VIEWER, display_name: 'Ava' } },
      { profiles: { id: 'u-jules', display_name: 'Jules Park' } },
    ],
  },
]

// The fake returns rows whole, so one row answers both the member count and the member list.
const membersOf = (...ids: string[]) =>
  ids.map((id) => ({
    count: ids.length,
    role: 'member',
    joined_at: '2026-08-17T12:00:00Z',
    profiles: { id, display_name: id },
  }))

/** Home for someone whose only groups are `groups`, once every group list has answered. */
async function renderHomeWith(groups: Record<string, unknown>[]) {
  const fake = resetDb({
    tables: {
      profiles: [viewerProfile],
      groups,
      group_balances: [],
      event_rsvps: [],
      expenses: [],
      settlements: [],
    },
  })
  fake.respond('rpc:my_timeline', { data: [] })
  const view = renderWithProviders(<HomeDashboard />, { path: '/home' })
  await waitFor(() =>
    expect(view.queryClient.getQueryState(groupKeys.list(VIEWER))?.status).toBe('success'),
  )
  await screen.findByText(t('home.summary.none'))
  return view
}

function seed({ items = timeline as object[], balances = true } = {}) {
  const fake = resetDb({
    tables: {
      profiles: [viewerProfile],
      groups: groupRows,
      group_balances: balances
        ? [
            { user_id: VIEWER, group_id: 'g-hike', net_cents: -6051 },
            { user_id: VIEWER, group_id: 'g-flat', net_cents: 2500 },
            { user_id: VIEWER, group_id: 'g-paris', net_cents: 1200 },
            { user_id: VIEWER, group_id: 'g-london', net_cents: -500 },
            { user_id: VIEWER, group_id: 'g-jules', net_cents: 300 },
          ]
        : [],
      event_rsvps: [],
    },
  })
  fake.respond('rpc:my_timeline', { data: items })
}

describe('HomeDashboard', () => {
  beforeEach(() => {
    window.localStorage.clear()
    myGroupsGate = null
    seed()
  })

  it('greets you and adds up what you owe across groups', async () => {
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    expect(await screen.findByRole('heading', { level: 1, name: /Ava/ })).toBeInTheDocument()
    const hero = await screen.findByRole('region', { name: t('home.balance.title') })
    expect(within(hero).getByText(t('home.balance.headlineOwe'))).toBeInTheDocument()
    expect(within(hero).getByText('You owe $32.51')).toBeInTheDocument()
    expect(within(hero).getByRole('link', { name: /Hike crew/ })).toHaveAttribute(
      'href',
      '/groups/g-hike',
    )
    // A one-on-one tab goes by the friend, never its stored name.
    expect(within(hero).getByRole('link', { name: /Jules Park/ })).toHaveAttribute(
      'href',
      '/groups/g-jules',
    )
    expect(within(hero).queryByText('Direct')).not.toBeInTheDocument()
    // Four groups and a friend: tabs are never counted as groups (Groups does not list them).
    expect(
      within(hero).getByText(new RegExp(t('home.balance.acrossGroupsAndFriends'))),
    ).toBeInTheDocument()
    // Every other currency with its amounts, never converted.
    expect(
      within(hero).getByText(
        t('home.balance.otherTotals', {
          list: `${t('home.balance.otherOwed', { amount: '€12.00' })} ${t('common.and')} ${t('home.balance.otherOwe', { amount: '£5.00' })}`,
        }),
      ),
    ).toBeInTheDocument()
  })

  it('lists what needs you, with RSVP right there', async () => {
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    expect(await screen.findByText(t('home.summary.some', { count: 2 }))).toBeInTheDocument()
    expect(screen.getByRole('link', { name: t('home.needsTimes') })).toHaveAttribute(
      'href',
      '/plans/ev-poll',
    )
    const rsvp = screen.getByRole('group', { name: t('home.needsRsvp') })
    fireEvent.click(within(rsvp).getByRole('button', { name: t('rsvp.short.going') }))
    await waitFor(() =>
      expect(rowsOf('event_rsvps')).toEqual([
        { event_id: 'ev-hike', user_id: VIEWER, status: 'going' },
      ]),
    )
  })

  it('shows what is coming up and your groups', async () => {
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    const upcoming = (await screen.findByRole('heading', { name: t('timeline.title') })).closest(
      'section',
    )!
    expect(await within(upcoming).findByRole('link', { name: /Sunset hike/ })).toHaveAttribute(
      'href',
      '/plans/ev-hike',
    )
    const groups = screen.getByRole('heading', { name: t('home.groups') }).closest('section')!
    expect(await within(groups).findByRole('link', { name: /Hike crew/ })).toHaveTextContent(
      t('home.members', { count: 4 }),
    )
    expect(within(groups).getByRole('link', { name: /Flat 4B/ })).toHaveTextContent('F')
    expect(within(groups).getByRole('link', { name: t('home.newGroup') })).toHaveAttribute(
      'href',
      '/groups',
    )
  })

  it('is calm when nothing needs you and everyone is square', async () => {
    seed({ items: [], balances: false })
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    expect(await screen.findByText(t('home.summary.none'))).toBeInTheDocument()
    expect(await screen.findByText(t('home.balance.settledHint'))).toBeInTheDocument()
    expect(screen.getByText(t('timeline.empty.title'))).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: t('home.needsYou') })).not.toBeInTheDocument()
  })

  it('mutes the zero figures on the balance card and keeps the all square headline olive', async () => {
    seed({ items: [], balances: false })
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    const hero = await screen.findByRole('region', { name: t('home.balance.title') })
    await within(hero).findByText(t('home.balance.settledHint'))
    // You owe and Owed to you: zero is muted grey, never tomato or olive (docs/design.md).
    const zeros = within(hero).getAllByText('$0.00')
    expect(zeros).toHaveLength(2)
    for (const zero of zeros) expect(zero.parentElement).toHaveAttribute('data-tone', 'settled')
    expect(within(hero).getByText(t('home.balance.settled'))).toHaveClass('text-hero-olive')
  })

  it('keeps what you owe tomato and what you are owed olive on the balance card', async () => {
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    const hero = await screen.findByRole('region', { name: t('home.balance.title') })
    const figure = (label: string) =>
      within(within(hero).getByText(label).parentElement!).getByText(/\d/, {
        selector: '.sr-only',
      }).parentElement
    await within(hero).findByText('You owe $32.51')
    expect(figure(t('home.balance.youOwe'))).toHaveAttribute('data-tone', 'owe')
    expect(figure(t('home.balance.owedToYou'))).toHaveAttribute('data-tone', 'owed')
  })

  it('walks a newcomer through the first steps, one at a time', async () => {
    const fake = resetDb({
      tables: { profiles: [viewerProfile], groups: [], group_balances: [], event_rsvps: [] },
    })
    fake.respond('rpc:my_timeline', { data: [] })
    const { unmount } = renderWithProviders(<HomeDashboard />, { path: '/home' })
    const steps = await screen.findByRole('region', { name: t('home.firstSteps.title') })
    expect(
      within(steps).getByRole('link', { name: t('home.firstSteps.groupAction') }),
    ).toHaveAttribute('href', '/groups?new=true')
    // Nothing can be planned without a group, so that prompt waits.
    expect(screen.queryByText(t('timeline.empty.title'))).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: t('home.newGroup') })).not.toBeInTheDocument()
    // No group, so there is no balance to show.
    expect(screen.queryByRole('region', { name: t('home.balance.title') })).not.toBeInTheDocument()
    unmount()

    // A group of one: the next step is people.
    const ownGroup = (...others: string[]) => ({
      ...groupRows[0]!,
      group_members: membersOf(VIEWER, ...others).map((m) =>
        m.profiles.id === VIEWER ? { ...m, role: 'owner' } : m,
      ),
    })
    const solo = await renderHomeWith([ownGroup()])
    const hers = await screen.findByRole('region', { name: t('home.firstSteps.title') })
    expect(
      within(hers).getByRole('link', { name: t('home.firstSteps.peopleAction') }),
    ).toHaveAttribute('href', '/groups/g-hike/members')
    solo.unmount()

    // People added by name, and nothing spent yet: the last step is the first expense.
    await renderHomeWith([ownGroup('u-ben')])
    const next = await screen.findByRole('region', { name: t('home.firstSteps.title') })
    expect(within(next).getByRole('link', { name: t('expenses.add') })).toHaveAttribute(
      'href',
      '/new/expense?groupId=g-hike',
    )
    expect(
      within(next).getByText(t('home.firstSteps.progress', { done: 2, total: 3 })),
    ).toBeInTheDocument()
    fireEvent.click(within(next).getByRole('button', { name: t('home.firstSteps.hide') }))
    expect(
      screen.queryByRole('region', { name: t('home.firstSteps.title') }),
    ).not.toBeInTheDocument()
  })

  /** Newcomer Home with the timeline, balances and plan groups in, the list of every group not. */
  async function renderNewcomerWaitingOnGroups() {
    let release = () => {}
    myGroupsGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fake = resetDb({
      tables: { profiles: [viewerProfile], groups: [], group_balances: [], event_rsvps: [] },
    })
    fake.respond('rpc:my_timeline', { data: [] })
    const view = renderWithProviders(<HomeDashboard />, { path: '/home' })
    await screen.findByText(t('home.summary.none'))
    const groupsKey = planQueries.groups(supabase).queryKey
    await waitFor(() => expect(view.queryClient.getQueryState(groupsKey)?.status).toBe('success'))
    return { ...view, release }
  }

  it('never shows a newcomer the plan prompt or Groups before the first steps card', async () => {
    const { release } = await renderNewcomerWaitingOnGroups()
    // Everything else has answered; whether this is a first visit is still unknown.
    expect(screen.queryByRole('heading', { name: t('home.groups') })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: t('timeline.title') })).not.toBeInTheDocument()
    expect(screen.queryByText(t('timeline.empty.title'))).not.toBeInTheDocument()
    // What does not depend on having a group is there meanwhile.
    expect(screen.getByRole('link', { name: new RegExp(t('insights.open')) })).toBeInTheDocument()

    release()
    expect(
      await screen.findByRole('region', { name: t('home.firstSteps.title') }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: t('home.groups') })).not.toBeInTheDocument()
    expect(screen.queryByText(t('timeline.empty.title'))).not.toBeInTheDocument()
  })

  it('stops waiting on a slow group list after a moment and shows Home whole', async () => {
    await renderNewcomerWaitingOnGroups()
    expect(screen.queryByRole('heading', { name: t('home.groups') })).not.toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: t('home.groups') }, { timeout: 4000 }),
    ).toBeInTheDocument()
    expect(screen.getByText(t('timeline.empty.title'))).toBeInTheDocument()
  })

  it('shows no first steps to someone who joined a group others run', async () => {
    await renderHomeWith([{ ...groupRows[0]!, group_members: membersOf(VIEWER, 'u-ben') }])
    expect(screen.queryByText(t('home.firstSteps.title'))).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Hike crew/ })).toBeInTheDocument()
  })

  it('ends the first steps with the first expense', async () => {
    const fake = resetDb({
      tables: {
        profiles: [viewerProfile],
        groups: [
          {
            ...groupRows[0]!,
            group_members: membersOf(VIEWER, 'u-ben').map((m) => ({ ...m, role: 'owner' })),
          },
        ],
        group_balances: [],
        event_rsvps: [],
        expenses: [{ id: 'e1', group_id: 'g-hike' }],
        settlements: [],
      },
    })
    fake.respond('rpc:my_timeline', { data: [] })
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    expect(await screen.findByText(t('home.balance.settledHint'))).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: t('home.newGroup') })).toBeInTheDocument()
    expect(screen.queryByText(t('home.firstSteps.title'))).not.toBeInTheDocument()
  })

  it('keeps a way to start a group on Home after a newcomer hides the first steps', async () => {
    await renderHomeWith([])
    const steps = await screen.findByRole('region', { name: t('home.firstSteps.title') })
    fireEvent.click(within(steps).getByRole('button', { name: t('home.firstSteps.hide') }))
    expect(
      screen.queryByRole('region', { name: t('home.firstSteps.title') }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: t('home.newGroup') })).toHaveAttribute(
      'href',
      '/groups',
    )
    expect(screen.getByText(t('timeline.empty.title'))).toBeInTheDocument()
  })

  it.each([
    [
      'an archived group',
      { ...groupRows[0]!, archived_at: '2026-10-01T00:00:00Z', group_members: membersOf(VIEWER) },
    ],
    ['a friend tab', { ...groupRows[4]!, group_members: membersOf(VIEWER, 'u-jules') }],
  ])('does not treat someone with only %s as new', async (_what, row) => {
    await renderHomeWith([row])
    expect(screen.queryByText(t('home.firstSteps.title'))).not.toBeInTheDocument()
    // Home is whole, as for anyone else: the plan prompt and the way to a new group.
    expect(screen.getByText(t('timeline.empty.title'))).toBeInTheDocument()
    expect(screen.getByRole('link', { name: t('home.newGroup') })).toHaveAttribute(
      'href',
      '/groups',
    )
  })

  it('never says nothing needs you while money is owed, in any currency', async () => {
    const fake = resetDb({
      tables: {
        profiles: [viewerProfile],
        groups: groupRows,
        group_balances: [
          { user_id: VIEWER, group_id: 'g-flat', net_cents: 0 },
          { user_id: VIEWER, group_id: 'g-london', net_cents: -2000 },
        ],
        event_rsvps: [],
      },
    })
    fake.respond('rpc:my_timeline', { data: [] })
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    expect(await screen.findByText(t('home.summary.balancesOpen'))).toBeInTheDocument()
    expect(screen.queryByText(t('home.summary.none'))).not.toBeInTheDocument()
    const hero = await screen.findByRole('region', { name: t('home.balance.title') })
    expect(
      within(hero).getByText(new RegExp(t('home.balance.acrossGroups', { count: 2 }))),
    ).toBeInTheDocument()
  })

  it('says so when balances cannot load, instead of loading forever', async () => {
    db().respond('from:group_balances', { error: { message: 'boom happened' } })
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.generic'))
    expect(screen.queryByText(t('home.summary.none'))).toBeNull()
  })

  it('celebrates being owed', async () => {
    resetDb({
      tables: {
        profiles: [viewerProfile],
        groups: groupRows,
        group_balances: [{ user_id: VIEWER, group_id: 'g-flat', net_cents: 2500 }],
      },
    })
    renderWithProviders(<HomeDashboard />, { path: '/home' })
    const hero = await screen.findByRole('region', { name: t('home.balance.title') })
    expect(within(hero).getByText(t('home.balance.headlineOwed'))).toBeInTheDocument()
  })
})
