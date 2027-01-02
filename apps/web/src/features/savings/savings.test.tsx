import type * as AuthModule from '@/lib/auth'
import type { SavingsGoal } from '@potluck/api'
import { t } from '@potluck/i18n'
import { Toaster } from '@potluck/ui'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { group, groupTables, member, VIEWER } from '@/test/fixtures'
import { viewerProfile } from '@/test/plan-fixtures'
import { renderWithProviders } from '@/test/render'
import { db, emitChange, resetDb } from '@/test/supabase'
import { formatDay, lastDueDay, whoSees } from './format'
import { GroupSavings, StartGroupSavings } from './group-savings'
import { PlanSavings, StartPlanSavings } from './plan-savings'
import { useGroupSavings } from './use-savings'

vi.mock('@/lib/supabase', () => import('@/test/supabase'))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  useUserId: () => VIEWER,
}))

/** Clicks and typing, settled before the next step. */
const user = {
  click: (el: HTMLElement) => act(async () => void fireEvent.click(el)),
  clear: (el: HTMLElement) => act(async () => void fireEvent.change(el, { target: { value: '' } })),
  type: (el: HTMLElement, value: string) =>
    act(async () => void fireEvent.change(el, { target: { value } })),
}

const event = { id: 'ev-1', title: 'Lake weekend' }

/** A goal as the server sends it to an organizer: 4 shares of $250. */
function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'goal-1',
    event_id: event.id,
    name: 'Lake weekend',
    tracks: 'amount',
    currency: 'USD',
    target_cents: 100000,
    split: 'equal',
    due_on: null,
    people_open: true,
    total_open: true,
    created_at: '2026-11-01T12:00:00Z',
    is_organizer: true,
    organizers: [VIEWER, 'u-ben'],
    saved: 34000,
    uncovered_cents: 0,
    people: [
      { user_id: VIEWER, share_cents: 25000, saved: 4000 },
      { user_id: 'u-ben', share_cents: 25000, saved: 25000 },
      { user_id: 'u-cleo', share_cents: 25000, saved: 5000 },
      { user_id: 'u-sam', share_cents: 25000, saved: 0 },
    ],
    ...overrides,
  }
}

const hidden = {
  is_organizer: false,
  organizers: ['u-ben', 'u-cleo'],
  uncovered_cents: null,
  people: [
    { user_id: VIEWER, share_cents: 25000, saved: 4000 },
    { user_id: 'u-ben', share_cents: null, saved: null },
    { user_id: 'u-cleo', share_cents: null, saved: null },
  ],
}

function seed(goals: unknown[], rsvps: Record<string, unknown>[] = []) {
  const people = [
    member(VIEWER, 'Ava Chen', 'owner'),
    member('u-ben', 'Ben Ortiz', 'admin'),
    member('u-cleo', 'Cleo Park'),
    { ...member('u-sam', 'Sam Reyes'), is_placeholder: true },
  ]
  return resetDb({
    tables: {
      ...groupTables(group({ members: people })),
      event_rsvps: rsvps,
      profiles: [
        viewerProfile,
        ...people.slice(1).map((p) => ({
          id: p.id,
          display_name: p.display_name,
          avatar_path: null,
          deleted_at: null,
          is_placeholder: p.id === 'u-sam',
        })),
      ],
    },
  }).respond('rpc:group_savings_goals', { data: goals })
}

function PlanHarness({ readOnly = false }: { readOnly?: boolean }) {
  const goals = useGroupSavings('g-hike')
  return (
    <>
      {!readOnly && <StartPlanSavings groupId="g-hike" event={event} goals={goals} />}
      <PlanSavings groupId="g-hike" event={event} goals={goals} readOnly={readOnly} />
      <Toaster label="Notifications" />
    </>
  )
}

function renderPlan(props: { readOnly?: boolean } = {}) {
  renderWithProviders(<PlanHarness {...props} />)
}

function GroupHarness({ readOnly = false }: { readOnly?: boolean }) {
  const { data } = useGroupSavings('g-hike')
  return (
    <>
      <p>{data ? 'loaded' : 'loading'}</p>
      {data && <GroupSavings groupId="g-hike" goals={data} readOnly={readOnly} />}
      <StartGroupSavings groupId="g-hike" goals={data} />
    </>
  )
}

const card = async () =>
  (await screen.findByRole('heading', { name: t('savings.title') })).closest('section')!

beforeEach(() => seed([row()]))

describe('a plan with a goal', () => {
  it('shows everyone together, you, and each person', async () => {
    renderPlan()
    const goal = within(await card())
    expect(goal.getByRole('progressbar', { name: t('savings.total.label') })).toHaveAttribute(
      'aria-valuetext',
      '$340.00 of $1,000.00',
    )
    expect(goal.getByRole('progressbar', { name: t('savings.yours.label') })).toHaveAttribute(
      'aria-valuetext',
      '$40.00 of $250.00',
    )
    const ben = await goal.findByRole('progressbar', {
      name: t('savings.people.personLabel', { name: 'Ben' }),
    })
    expect(ben).toHaveAttribute('aria-valuenow', '100')
  })

  it('says what is hidden instead of showing a number that is not there', async () => {
    seed([row({ ...hidden, people_open: false, total_open: false, saved: null })])
    renderPlan()
    const goal = within(await card())
    expect(goal.getAllByRole('progressbar')).toHaveLength(1)
    expect(goal.getByText('Saving up $1,000.00')).toBeInTheDocument()
    const line = goal.getByText(new RegExp(t('savings.visibility.allHidden')))
    await waitFor(() =>
      expect(line).toHaveTextContent(t('savings.visibility.organizers', { names: 'Ben and Cleo' })),
    )
    expect(goal.queryByRole('button', { name: t('savings.edit') })).not.toBeInTheDocument()
  })

  it('tells an organizer when a share is not covered, and how to fix it', async () => {
    seed([row({ uncovered_cents: 25000 })])
    renderPlan()
    const goal = within(await card())
    expect(goal.getByText(/\$250\.00 is not covered/)).toBeInTheDocument()
    await user.click(goal.getByRole('button', { name: t('savings.uncoveredAction') }))
    expect(await screen.findByRole('dialog', { name: t('savings.form.editTitle') })).toBeVisible()
  })

  it('has nothing to update for someone without a share, or in an archived group', async () => {
    seed([row({ people: [{ user_id: 'u-ben', share_cents: 100000, saved: 0 }] })])
    renderPlan({ readOnly: true })
    const goal = within(await card())
    expect(goal.getByText(t('savings.yours.none'))).toBeInTheDocument()
    expect(goal.queryByRole('button', { name: t('savings.update.action') })).toBeNull()
    expect(goal.queryByRole('button', { name: t('savings.edit') })).toBeNull()
  })

  it('suggests a weekly amount when there is a day to be ready by', async () => {
    const due = new Date(Date.now() + 70 * 86_400_000).toISOString().slice(0, 10)
    seed([row({ due_on: due })])
    renderPlan()
    expect(within(await card()).getByText(/About \$21 a week gets you there by/)).toBeVisible()
  })

  it('celebrates more than a full share without a negative in sight', async () => {
    seed([row({ people: [{ user_id: VIEWER, share_cents: 25000, saved: 26000 }], saved: 100000 })])
    renderPlan()
    const goal = within(await card())
    expect(goal.getByText(t('savings.yours.extra', { amount: '$10.00' }))).toBeInTheDocument()
    expect(goal.getByText(t('savings.total.reached'))).toBeInTheDocument()
  })

  it('keeps the day when only organizers see the total of a percent goal', async () => {
    const thisYear = `${new Date().getFullYear()}-12-31`
    seed([
      row({
        ...hidden,
        tracks: 'percent',
        currency: null,
        target_cents: null,
        due_on: thisYear,
        people_open: false,
        total_open: false,
        saved: null,
      }),
    ])
    renderPlan()
    expect(within(await card()).getByText('By Dec 31')).toBeInTheDocument()
  })

  it('looks up the name of someone who just joined', async () => {
    renderPlan()
    await card()
    const reads = () => db().queries('profiles').length
    const before = reads()
    emitChange('activity', 'INSERT', { verb: 'member.joined' })
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
  })

  it('refetches when the goal moves or someone leaves, not for other news', async () => {
    renderPlan()
    await card()
    const calls = () => db().rpcArgs('group_savings_goals').length
    const before = calls()
    emitChange('activity', 'INSERT', { verb: 'expense.created' })
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(calls()).toBe(before)
    emitChange('savings_goals', 'UPDATE')
    await waitFor(() => expect(calls()).toBe(before + 1))
    emitChange('activity', 'INSERT', { verb: 'member.left' })
    await waitFor(() => expect(calls()).toBe(before + 2))
  })

  it('says so when goals do not load, with a way to try again', async () => {
    seed([]).respond('rpc:group_savings_goals', { error: { message: 'boom' } })
    resetDb({ tables: { profiles: [viewerProfile] } }).respond('rpc:group_savings_goals', {
      error: { message: 'boom' },
    })
    renderPlan()
    expect(await screen.findByText(t('savings.loadFailed'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t('common.retry') })).toBeInTheDocument()
  })
})

describe('updating progress', () => {
  const openUpdate = async () => {
    await user.click(within(await card()).getByRole('button', { name: t('savings.update.action') }))
    return within(await screen.findByRole('dialog'))
  }
  const amount = (sheet: Awaited<ReturnType<typeof openUpdate>>) =>
    sheet.getByRole('textbox', { name: t('savings.update.amountLabel') })

  it('adds to the number in the box, saves only on Save, and can undo it', async () => {
    db().respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    const sheet = await openUpdate()
    expect(sheet.getByText(t('savings.sees.everyone'))).toBeInTheDocument()
    expect(amount(sheet)).toHaveFocus()
    await user.type(amount(sheet), '30')
    await user.click(sheet.getByRole('button', { name: 'Add $50' }))
    expect(amount(sheet)).toHaveValue('80')
    await user.click(sheet.getByRole('button', { name: 'Add $20' }))
    expect(amount(sheet)).toHaveValue('100')
    expect(db().rpcArgs('set_savings_progress')).toHaveLength(0)
    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    await user.click(await screen.findByRole('button', { name: t('common.undo') }))
    await waitFor(() => expect(db().rpcArgs('set_savings_progress')).toHaveLength(2))
    expect(db().rpcArgs('set_savings_progress')).toEqual([
      { goal_id: 'goal-1', saved: 10000, people_open: true, total_open: true },
      { goal_id: 'goal-1', saved: 4000, people_open: true, total_open: true },
    ])
  })

  it('saves only a number that changes something, and reads an empty box as zero', async () => {
    db().respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    const sheet = await openUpdate()
    const save = sheet.getByRole('button', { name: t('common.save') })
    expect(save).toBeDisabled()
    await user.click(sheet.getByRole('button', { name: t('savings.update.all') }))
    expect(amount(sheet)).toHaveValue('250')
    await user.type(amount(sheet), '40')
    expect(save).toBeDisabled()
    await user.clear(amount(sheet))
    await user.click(save)
    await waitFor(() => expect(db().rpcArgs('set_savings_progress')).toMatchObject([{ saved: 0 }]))
  })

  it('offers to undo the latest update only', async () => {
    db().respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    for (const add of ['Add $20', 'Add $50']) {
      const sheet = await openUpdate()
      await user.click(sheet.getByRole('button', { name: add }))
      await user.click(sheet.getByRole('button', { name: t('common.save') }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    await screen.findByText(t('savings.update.saved', { saved: '$90.00', share: '$250.00' }))
    expect(screen.getAllByRole('button', { name: t('common.undo') })).toHaveLength(1)
  })

  it('says so when the last one gets everyone to 100 percent', async () => {
    const percent = (saved: number, mine: number) =>
      row({
        ...hidden,
        tracks: 'percent',
        currency: null,
        target_cents: null,
        people_open: false,
        saved,
        people: [
          { user_id: VIEWER, share_cents: null, saved: mine },
          { user_id: 'u-ben', share_cents: null, saved: null },
        ],
      })
    seed([percent(70, 40)])
      .respond('rpc:group_savings_goals', { data: [percent(100, 100)] })
      .respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    const sheet = await openUpdate()
    await user.click(sheet.getByRole('button', { name: t('savings.update.all') }))
    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    await screen.findByRole('button', { name: t('common.undo') })
    // In the toast and on the card, and nothing about the person's own part.
    expect(screen.getAllByText(t('savings.total.reached'))).toHaveLength(2)
    expect(screen.queryByText(t('savings.yours.donePercent'))).toBeNull()
  })

  it('says the target is reached, once, when one person covers the rest', async () => {
    db().respond('rpc:group_savings_goals', { data: [row({ saved: 100000 })] })
    db().respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    const sheet = await openUpdate()
    await user.type(amount(sheet), '700')
    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    await screen.findByRole('button', { name: t('common.undo') })
    expect(screen.getAllByText(t('savings.total.reached'))).toHaveLength(2)
    expect(screen.queryByText(t('savings.yours.done'))).toBeNull()
  })

  it('keeps the number back when more people can see it than it said', async () => {
    db().respond('rpc:set_savings_progress', { error: { message: 'savings_visibility_changed' } })
    renderPlan()
    const sheet = await openUpdate()
    await user.click(sheet.getByRole('button', { name: 'Add $20' }))
    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    expect(await screen.findByRole('alert')).toHaveTextContent(t('savings.update.changed'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('keeps its word about who sees the number when an organizer opens up progress meanwhile', async () => {
    const closed = row({ people_open: false, total_open: false })
    seed([closed]).respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    const sheet = await openUpdate()
    const line = sheet.getByText(/^Only /)
    await user.click(sheet.getByRole('button', { name: 'Add $20' }))

    db().respond('rpc:group_savings_goals', {
      data: [row({ people_open: true, total_open: true })],
    })
    // The card behind the sheet follows; what the sheet said stays.
    await waitFor(() => {
      emitChange('savings_goals', 'UPDATE', { group_id: 'g-hike' })
      expect(screen.getByText(t('savings.visibility.allOpen'))).toBeInTheDocument()
    })
    expect(line).toBeInTheDocument()

    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    expect(await screen.findByRole('alert')).toHaveTextContent(t('savings.update.changed'))
    expect(db().rpcArgs('set_savings_progress')).toHaveLength(0)
    expect(sheet.getByText(t('savings.sees.everyone'))).toBeInTheDocument()

    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    await waitFor(() =>
      expect(db().rpcArgs('set_savings_progress')).toEqual([
        expect.objectContaining({ people_open: true, total_open: true }),
      ]),
    )
  })

  it('moves in percent when that is how the goal is tracked', async () => {
    seed([
      row({
        tracks: 'percent',
        currency: null,
        target_cents: null,
        saved: 30,
        people: [{ user_id: VIEWER, share_cents: null, saved: 40 }],
      }),
    ]).respond('rpc:set_savings_progress', { error: { message: 'group_archived' } })
    renderPlan()
    const goal = within(await card())
    expect(goal.getByText('30%')).toBeInTheDocument()
    expect(goal.getByText(t('savings.yours.percent', { percent: '40%' }))).toBeInTheDocument()
    await user.click(goal.getByRole('button', { name: t('savings.update.action') }))
    const slider = await screen.findByRole('slider', { name: t('savings.update.percentLabel') })
    expect(slider).toHaveAttribute('aria-valuetext', '40%')
    expect(slider).toHaveFocus()
    await user.click(screen.getByRole('button', { name: t('savings.update.all') }))
    expect(slider).toHaveAttribute('aria-valuetext', '100%')
    await user.click(screen.getByRole('button', { name: t('common.save') }))
    expect(await screen.findByRole('alert')).toHaveTextContent(t('savings.errors.group_archived'))
  })

  it('lets an organizer update someone who is not on Potluck yet, and nobody else', async () => {
    db().respond('rpc:set_savings_progress', { data: null })
    renderPlan()
    const goal = within(await card())
    const update = await goal.findByRole('button', {
      name: t('savings.people.updateFor', { name: 'Sam' }),
    })
    expect(
      goal.queryByRole('button', { name: t('savings.people.updateFor', { name: 'Ben' }) }),
    ).toBeNull()
    await user.click(update)
    expect(
      await screen.findByRole('dialog', { name: t('savings.update.titleFor', { name: 'Sam' }) }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: t('savings.update.allFor') }))
    await user.click(screen.getByRole('button', { name: t('common.save') }))
    expect(
      await screen.findByText(t('savings.update.doneFor', { name: 'Sam' })),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(db().rpcArgs('set_savings_progress')).toMatchObject([
        { user_id: 'u-sam', saved: 25000 },
      ]),
    )
  })
})

describe('making a goal', () => {
  it('starts from one quiet button and needs only a target', async () => {
    seed([]).respond('rpc:create_savings_goal', { data: 'goal-9' })
    renderPlan()
    await user.click(await screen.findByRole('button', { name: t('savings.startPlan') }))
    const sheet = within(await screen.findByRole('dialog', { name: t('savings.form.createTitle') }))
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    expect(await sheet.findByText(t('savings.form.targetRequired'))).toBeInTheDocument()
    const target = sheet.getByRole('textbox', { name: t('savings.form.targetLabel') })
    await user.type(target, '0.03')
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    expect(await sheet.findByText(t('savings.form.shareMissing'))).toBeInTheDocument()
    await user.type(target, '1000')
    expect(sheet.getByText('4 people, $250.00 each')).toBeInTheDocument()
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    await waitFor(() => expect(db().rpcArgs('create_savings_goal')).toHaveLength(1))
    expect(db().rpcArgs('create_savings_goal')[0]).toMatchObject({
      payload: {
        group_id: 'g-hike',
        event_id: 'ev-1',
        name: null,
        tracks: 'amount',
        currency: 'USD',
        target_cents: 100000,
        split: 'equal',
        people: [VIEWER, 'u-ben', 'u-cleo', 'u-sam'].map((user_id) => ({ user_id })),
        due_on: null,
        people_open: true,
        total_open: true,
      },
    })
  })

  it('puts the cursor on the target, and leaves out whoever cannot come', async () => {
    seed(
      [],
      [
        { event_id: 'ev-1', user_id: 'u-cleo', status: 'declined', updated_at: '2026-11-01' },
        { event_id: 'ev-1', user_id: 'u-ben', status: 'maybe', updated_at: '2026-11-01' },
      ],
    )
    renderPlan()
    await user.click(await screen.findByRole('button', { name: t('savings.startPlan') }))
    const sheet = within(await screen.findByRole('dialog'))
    expect(await sheet.findByRole('textbox', { name: t('savings.form.targetLabel') })).toHaveFocus()
    expect(sheet.getByText('3 people, equal shares')).toBeInTheDocument()
    await user.click(
      sheet.getByRole('button', { name: `${t('savings.form.change')}: ${t('savings.form.who')}` }),
    )
    expect(sheet.getByRole('checkbox', { name: 'Cleo' })).not.toBeChecked()
    expect(sheet.getByRole('checkbox', { name: 'Ben' })).toBeChecked()
  })

  it('hands out exact shares and says what is left over', async () => {
    seed([]).respond('rpc:create_savings_goal', { error: { message: 'savings_goal_exists' } })
    renderPlan()
    await user.click(await screen.findByRole('button', { name: t('savings.startPlan') }))
    const sheet = within(await screen.findByRole('dialog'))
    await user.type(sheet.getByRole('textbox', { name: t('savings.form.targetLabel') }), '100')
    const change = t('savings.form.change')
    await user.click(sheet.getByRole('button', { name: `${change}: ${t('savings.form.who')}` }))
    await user.click(sheet.getByRole('checkbox', { name: 'Sam' }))
    await user.click(sheet.getByRole('checkbox', { name: 'Cleo' }))
    await user.click(sheet.getByRole('radio', { name: t('savings.form.split.exact') }))
    const ben = sheet.getByRole('textbox', { name: t('savings.form.shareOf', { name: 'Ben' }) })
    expect(ben).toHaveValue('50')
    await user.clear(ben)
    await user.type(ben, '30')
    expect(sheet.getByText(t('savings.form.left', { amount: '$20.00' }))).toBeInTheDocument()
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    await waitFor(() =>
      expect(sheet.getByText(t('savings.form.left', { amount: '$20.00' }))).toHaveFocus(),
    )
    expect(db().rpcArgs('create_savings_goal')).toHaveLength(0)
    await user.type(ben, '0')
    await user.type(
      sheet.getByRole('textbox', { name: t('savings.form.shareOf', { name: 'You' }) }),
      '100',
    )
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    expect(await sheet.findByText(t('savings.form.shareMissing'))).toBeInTheDocument()
    await user.type(
      sheet.getByRole('textbox', { name: t('savings.form.shareOf', { name: 'You' }) }),
      '50',
    )
    await user.clear(ben)
    await user.type(ben, '50')
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    expect(await sheet.findByText(t('savings.errors.savings_goal_exists'))).toBeInTheDocument()
  })

  it('holds the form still after a lost reply, and tries again under the same id', async () => {
    seed([]).respond(
      'rpc:create_savings_goal',
      { error: { message: 'TypeError: Failed to fetch', code: '' } },
      { data: 'goal-9' },
    )
    renderPlan()
    await user.click(await screen.findByRole('button', { name: t('savings.startPlan') }))
    const sheet = within(await screen.findByRole('dialog'))
    const target = sheet.getByRole('textbox', { name: t('savings.form.targetLabel') })
    await user.type(target, '100')
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    const again = await sheet.findByRole('button', { name: t('common.retry') })
    expect(sheet.getByText(t('app.offline.failed'))).toBeInTheDocument()
    expect(target).toBeDisabled()
    await user.click(again)
    await waitFor(() => expect(db().rpcArgs('create_savings_goal')).toHaveLength(2))
    const [first, second] = db().rpcArgs('create_savings_goal')
    expect(second).toEqual(first)
  })

  it('shows who sees what before anyone is in it', async () => {
    seed([])
    renderPlan()
    await user.click(await screen.findByRole('button', { name: t('savings.startPlan') }))
    const sheet = within(await screen.findByRole('dialog'))
    await user.click(
      sheet.getByRole('button', {
        name: `${t('savings.form.change')}: ${t('savings.form.visibility')}`,
      }),
    )
    const people = within(sheet.getByRole('radiogroup', { name: t('savings.form.peopleSetting') }))
    const total = within(sheet.getByRole('radiogroup', { name: t('savings.form.totalSetting') }))
    const organizers = { name: t('savings.form.organizers') }
    await user.click(total.getByRole('radio', organizers))
    expect(sheet.getByText(t('savings.form.addsUp'))).toBeInTheDocument()
    await user.click(people.getByRole('radio', organizers))
    expect(sheet.queryByText(t('savings.form.addsUp'))).toBeNull()
    // The switches and the preview say it; one more sentence would only repeat them.
    expect(sheet.queryByText(t('savings.visibility.allHidden'))).toBeNull()
    await user.click(total.getByRole('radio', { name: t('savings.form.everyone') }))
    expect(sheet.getByText(t('savings.form.givesAway'))).toBeInTheDocument()
  })
})

describe('changing a goal', () => {
  const edit = async () => {
    await user.click(within(await card()).getByRole('button', { name: t('savings.edit') }))
    return within(await screen.findByRole('dialog', { name: t('savings.form.editTitle') }))
  }

  it('asks before showing numbers people entered for organizers only', async () => {
    seed([row({ people_open: false })]).respond(
      'rpc:update_savings_goal',
      { error: { message: 'savings_reveal_unconfirmed' } },
      { data: null },
    )
    renderPlan()
    const sheet = await edit()
    await user.click(
      sheet.getByRole('button', {
        name: `${t('savings.form.change')}: ${t('savings.form.visibility')}`,
      }),
    )
    await user.click(
      within(sheet.getByRole('radiogroup', { name: t('savings.form.peopleSetting') })).getByRole(
        'radio',
        { name: t('savings.form.everyone') },
      ),
    )
    await user.click(sheet.getByRole('button', { name: t('common.save') }))
    await user.click(await screen.findByRole('button', { name: t('savings.form.revealAction') }))
    await waitFor(() => expect(db().rpcArgs('update_savings_goal')).toHaveLength(2))
    expect(db().rpcArgs('update_savings_goal')).toMatchObject([
      { payload: { people_open: true, confirm_reveal: false } },
      { payload: { people_open: true, confirm_reveal: true } },
    ])
  })

  it('starts exact shares from what is equal now, not from when the goal was made', async () => {
    renderPlan()
    const sheet = await edit()
    await user.type(sheet.getByRole('textbox', { name: t('savings.form.targetLabel') }), '2000')
    await user.click(
      sheet.getByRole('button', { name: `${t('savings.form.change')}: ${t('savings.form.who')}` }),
    )
    await user.click(sheet.getByRole('radio', { name: t('savings.form.split.exact') }))
    expect(
      sheet.getByRole('textbox', { name: t('savings.form.shareOf', { name: 'Ben' }) }),
    ).toHaveValue('500')
  })

  it('warns that taking someone out drops their number', async () => {
    renderPlan()
    const sheet = await edit()
    await user.click(
      sheet.getByRole('button', { name: `${t('savings.form.change')}: ${t('savings.form.who')}` }),
    )
    await user.click(sheet.getByRole('checkbox', { name: 'Cleo' }))
    expect(sheet.getByText(t('savings.form.takenOut'))).toBeInTheDocument()
  })

  it('deletes after a yes', async () => {
    db().respond('rpc:delete_savings_goal', { data: null })
    renderPlan()
    const sheet = await edit()
    await user.click(sheet.getByRole('button', { name: t('savings.form.delete') }))
    const ask = within(await screen.findByRole('dialog', { name: t('savings.form.deleteTitle') }))
    expect(db().rpcArgs('delete_savings_goal')).toHaveLength(0)
    await user.click(ask.getByRole('button', { name: t('savings.form.delete') }))
    await waitFor(() =>
      expect(db().rpcArgs('delete_savings_goal')).toEqual([{ goal_id: 'goal-1' }]),
    )
  })
})

describe("a group's goals", () => {
  it('lists goals for plans as links and keeps its own open', async () => {
    seed([
      row({ ...hidden, people_open: false, total_open: false, saved: null }),
      row({ id: 'goal-2', event_id: null, name: 'New sofa' }),
    ])
    renderWithProviders(<GroupHarness />)
    const link = await screen.findByRole('link', { name: /Lake weekend/ })
    expect(link).toHaveAttribute('href', '/plans/ev-1')
    expect(link).toHaveAccessibleName('Lake weekend You: $40.00 of $250.00')
    expect(screen.getByRole('heading', { name: 'New sofa' })).toBeInTheDocument()
    expect(screen.getAllByText(t('savings.trackerNote'))).toHaveLength(1)
    // One "?" for the section, none on the cards.
    expect(screen.getAllByRole('button', { name: t('help.topics.savingsGoals') })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: t('savings.startGroup') })).toBeNull()
    expect(screen.getByRole('button', { name: t('savings.newGoal') })).toBeInTheDocument()
  })

  it('shows your own progress in a row that has the total too', async () => {
    seed([row()])
    renderWithProviders(<GroupHarness />)
    expect(await screen.findByRole('link', { name: /Lake weekend/ })).toHaveAccessibleName(
      'Lake weekend $340.00 of $1,000.00 You: $40.00 of $250.00',
    )
  })

  it('takes no day that has passed, except the one a goal already had', async () => {
    seed([row({ id: 'goal-2', event_id: null, name: 'New sofa', due_on: '2026-01-10' })]).respond(
      'rpc:update_savings_goal',
      { data: null },
    )
    renderWithProviders(<GroupHarness />)
    await user.click(
      await screen.findByRole('button', { name: t('savings.editNamed', { name: 'New sofa' }) }),
    )
    const sheet = within(await screen.findByRole('dialog'))
    const due = sheet.getByLabelText(t('savings.form.dueLabel'))
    const save = sheet.getByRole('button', { name: t('common.save') })
    expect(sheet.getByRole('textbox', { name: t('savings.form.nameLabel') })).toHaveAttribute(
      'maxlength',
      '60',
    )
    await user.type(due, '2026-01-11')
    await user.click(save)
    expect(await sheet.findByText(t('savings.form.duePassed'))).toBeInTheDocument()
    await user.type(due, '2999-01-01')
    await user.click(save)
    expect(await sheet.findByText(t('savings.form.dueTooFar'))).toBeInTheDocument()
    expect(due).toHaveAttribute('max', lastDueDay(new Date().toISOString().slice(0, 10)))
    await user.type(due, '2026-01-10')
    await user.click(save)
    await waitFor(() =>
      expect(db().rpcArgs('update_savings_goal')).toMatchObject([
        { payload: { due_on: '2026-01-10' } },
      ]),
    )
  })

  it('needs a name when there is no plan to name it after', async () => {
    seed([]).respond('rpc:create_savings_goal', { data: 'goal-9' })
    renderWithProviders(<GroupHarness />)
    await user.click(await screen.findByRole('button', { name: t('savings.startGroup') }))
    const sheet = within(await screen.findByRole('dialog'))
    await user.click(sheet.getByRole('radio', { name: t('savings.form.tracks.percent') }))
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    expect(await sheet.findByText(t('savings.form.nameRequired'))).toBeInTheDocument()
    await user.type(sheet.getByRole('textbox', { name: t('savings.form.nameLabel') }), 'New sofa')
    await user.click(sheet.getByRole('button', { name: t('savings.form.create') }))
    await waitFor(() =>
      expect(db().rpcArgs('create_savings_goal')).toMatchObject([
        {
          payload: {
            name: 'New sofa',
            tracks: 'percent',
            currency: null,
            target_cents: null,
            event_id: null,
          },
        },
      ]),
    )
  })
})

describe('whoSees', () => {
  const names: Record<string, string> = { a: 'Ava', b: 'Ben', me: 'you' }
  const nameOf = (id: string) => names[id]!
  const goal = (patch: Partial<SavingsGoal>) =>
    ({
      peopleOpen: false,
      totalOpen: false,
      organizers: ['a', 'b'],
      people: [1, 2, 3].map((n) => ({ userId: `p${n}`, shareCents: null, saved: null })),
      ...patch,
    }) as SavingsGoal

  it('names everyone who will see the number', () => {
    expect(whoSees(goal({ peopleOpen: true }), 'me', nameOf)).toBe(t('savings.sees.everyone'))
    expect(whoSees(goal({}), 'me', nameOf)).toBe('Only you, Ava and Ben see this number.')
    expect(whoSees(goal({ organizers: ['me'] }), 'me', nameOf)).toBe(t('savings.sees.onlyYou'))
  })

  it('is honest about what an open total gives away', () => {
    expect(whoSees(goal({ totalOpen: true }), 'me', nameOf)).toContain(t('savings.sees.inTotal'))
    const two = goal({ totalOpen: true, people: goal({}).people.slice(1) })
    expect(whoSees(two, 'me', nameOf)).toContain(t('savings.sees.givesAway'))
  })
})

describe('formatDay', () => {
  it('never throws, whatever day a goal came with', () => {
    for (const day of ['infinity', '-infinity', '20270-03-01', '2027-13-45', '']) {
      expect(formatDay(day, '2026-06-01')).toBe(day)
    }
  })

  it('leaves out the year when it is this one', () => {
    expect(formatDay('2026-08-01', '2026-06-01')).toBe('Aug 1')
    expect(formatDay('2027-01-03', '2026-06-01')).toBe('Jan 3, 2027')
  })
})
