import { describe, expect, it } from 'vitest'
import {
  createSavingsGoal,
  deleteSavingsGoal,
  fetchGroupSavings,
  savingsKeys,
  savingsQueries,
  setSavingsProgress,
  updateSavingsGoal,
  type SavingsGoalSettings,
} from './savings'
import { fakeSupabase } from './testing/fake-supabase'

const row = {
  id: 'goal',
  event_id: 'plan',
  name: 'Lake weekend',
  tracks: 'amount',
  currency: 'USD',
  target_cents: 50000,
  split: 'equal',
  due_on: '2026-08-01',
  people_open: false,
  total_open: false,
  created_at: '2026-06-01T10:00:00+00:00',
  is_organizer: false,
  organizers: ['ava'],
  saved: null,
  uncovered_cents: null,
  people: [
    { user_id: 'ava', share_cents: null, saved: null },
    { user_id: 'mia', share_cents: 25000, saved: 5000 },
  ],
}

const settings: SavingsGoalSettings = {
  name: null,
  targetCents: 50000,
  split: 'equal',
  people: [{ userId: 'ava', shareCents: 1 }, { userId: 'mia' }],
  dueOn: null,
  peopleOpen: true,
  totalOpen: false,
}

describe('fetchGroupSavings', () => {
  it('reads a goal, with hidden numbers as null', async () => {
    const fake = fakeSupabase().respond('rpc:group_savings_goals', { data: [row] })
    expect(await fetchGroupSavings(fake.client, 'g')).toEqual([
      {
        id: 'goal',
        eventId: 'plan',
        name: 'Lake weekend',
        tracks: 'amount',
        currency: 'USD',
        targetCents: 50000,
        split: 'equal',
        dueOn: '2026-08-01',
        peopleOpen: false,
        totalOpen: false,
        isOrganizer: false,
        organizers: ['ava'],
        saved: null,
        uncoveredCents: 0,
        people: [
          { userId: 'ava', shareCents: null, saved: null },
          { userId: 'mia', shareCents: 25000, saved: 5000 },
        ],
      },
    ])
  })

  it('tells an organizer what nobody covers', async () => {
    const fake = fakeSupabase().respond('rpc:group_savings_goals', {
      data: [{ ...row, is_organizer: true, saved: 5000, uncovered_cents: 25000 }],
    })
    const [goal] = await fetchGroupSavings(fake.client, 'g')
    expect(goal).toMatchObject({ saved: 5000, uncoveredCents: 25000 })
  })

  it('throws what the server says', async () => {
    const error = { message: 'not_a_member' }
    const fake = fakeSupabase().respond('rpc:group_savings_goals', { error })
    await expect(fetchGroupSavings(fake.client, 'g')).rejects.toEqual(error)
  })

  it('has one cache entry per group', async () => {
    const fake = fakeSupabase().respond('rpc:group_savings_goals', { data: [] })
    const options = savingsQueries.group(fake.client, 'g')
    expect(options.queryKey).toEqual(savingsKeys.group('g'))
    expect(await options.queryFn!({} as never)).toEqual([])
  })
})

describe('writing', () => {
  it('creates a goal and returns its id', async () => {
    const fake = fakeSupabase().respond('rpc:create_savings_goal', { data: 'goal' })
    const id = await createSavingsGoal(fake.client, {
      ...settings,
      groupId: 'g',
      eventId: 'plan',
      tracks: 'amount',
      currency: 'USD',
      requestId: 'r1',
    })
    expect(id).toBe('goal')
    expect(fake.rpcArgs('create_savings_goal')[0]).toEqual({
      payload: {
        name: null,
        target_cents: 50000,
        split: 'equal',
        people: [{ user_id: 'ava' }, { user_id: 'mia' }],
        due_on: null,
        people_open: true,
        total_open: false,
        group_id: 'g',
        event_id: 'plan',
        tracks: 'amount',
        currency: 'USD',
        request_id: 'r1',
      },
    })
  })

  it('sends shares for an exact split, and says yes to a reveal only when asked', async () => {
    const fake = fakeSupabase().respond('rpc:update_savings_goal', { data: null })
    await updateSavingsGoal(fake.client, 'goal', { ...settings, split: 'exact' })
    expect(fake.rpcArgs('update_savings_goal')[0]).toMatchObject({
      goal_id: 'goal',
      payload: {
        people: [
          { user_id: 'ava', share_cents: 1 },
          { user_id: 'mia', share_cents: 0 },
        ],
        confirm_reveal: false,
      },
    })
  })

  it('sends progress with what the person was told about who sees it', async () => {
    const fake = fakeSupabase().respond('rpc:set_savings_progress', { data: null })
    await setSavingsProgress(fake.client, { id: 'goal', peopleOpen: true, totalOpen: false }, 42)
    expect(fake.rpcArgs('set_savings_progress')[0]).toEqual({
      goal_id: 'goal',
      saved: 42,
      people_open: true,
      total_open: false,
    })
  })

  it('names the person when an organizer updates a saved seat', async () => {
    const fake = fakeSupabase().respond('rpc:set_savings_progress', { data: null })
    await setSavingsProgress(
      fake.client,
      { id: 'goal', peopleOpen: true, totalOpen: true },
      1,
      'sam',
    )
    expect(fake.rpcArgs('set_savings_progress')[0]).toMatchObject({ user_id: 'sam' })
  })

  it.each([
    [
      'create_savings_goal',
      (c: ReturnType<typeof fakeSupabase>['client']) =>
        createSavingsGoal(c, {
          ...settings,
          groupId: 'g',
          eventId: null,
          tracks: 'percent',
          currency: null,
          requestId: 'r',
        }),
    ],
    [
      'update_savings_goal',
      (c: ReturnType<typeof fakeSupabase>['client']) =>
        updateSavingsGoal(c, 'goal', settings, { confirmReveal: true }),
    ],
    [
      'set_savings_progress',
      (c: ReturnType<typeof fakeSupabase>['client']) =>
        setSavingsProgress(c, { id: 'goal', peopleOpen: true, totalOpen: true }, 1),
    ],
    [
      'delete_savings_goal',
      (c: ReturnType<typeof fakeSupabase>['client']) => deleteSavingsGoal(c, 'goal'),
    ],
  ] as const)('%s throws what the server says', async (rpc, call) => {
    const error = { message: 'group_archived' }
    const fake = fakeSupabase().respond(`rpc:${rpc}`, { error })
    await expect(call(fake.client)).rejects.toEqual(error)
  })

  it('deletes a goal', async () => {
    const fake = fakeSupabase().respond('rpc:delete_savings_goal', { data: null })
    await expect(deleteSavingsGoal(fake.client, 'goal')).resolves.toBeUndefined()
  })
})
