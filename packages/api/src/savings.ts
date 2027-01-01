/**
 * Savings goals (ADR 24): a group saves up together and everyone says how far along they are.
 * Potluck only keeps track; nothing here touches balances or expenses.
 *
 * Everything is read through `group_savings_goals`, which leaves out (null) the numbers the
 * viewer may not see, so a hidden number never reaches the client.
 */
import { queryOptions } from '@tanstack/react-query'
import type { Database } from './database.types'
import type { PotluckClient } from './index'

type GoalRow = Database['public']['Functions']['group_savings_goals']['Returns'][number]

export type SavingsTracks = 'amount' | 'percent'
export type SavingsSplit = 'equal' | 'exact'

export interface SavingsPerson {
  userId: string
  /** Their part of the target. Null in a percent goal, and when `saved` is hidden. */
  shareCents: number | null
  /** Minor units or whole percent. Null when only organizers may see it. */
  saved: number | null
}

export interface SavingsGoal {
  id: string
  /** The plan it is for, if any. */
  eventId: string | null
  name: string
  tracks: SavingsTracks
  /** Null in a percent goal. */
  currency: string | null
  targetCents: number | null
  split: SavingsSplit
  /** The plan's day, or the one picked for a goal without a plan. */
  dueOn: string | null
  /** Everyone in the group sees each person's progress; otherwise organizers only. */
  peopleOpen: boolean
  /** Everyone in the group sees the overall progress; otherwise organizers only. */
  totalOpen: boolean
  isOrganizer: boolean
  organizers: string[]
  /** Overall: a sum in minor units, or the average percent. Null when the viewer may not see it. */
  saved: number | null
  /** Organizers only: the part of the target nobody has a share of since someone left. */
  uncoveredCents: number
  people: SavingsPerson[]
}

export interface SavingsGoalSettings {
  name: string | null
  targetCents: number | null
  split: SavingsSplit
  /** `shareCents` counts for an exact split only. */
  people: { userId: string; shareCents?: number }[]
  dueOn: string | null
  peopleOpen: boolean
  totalOpen: boolean
}

export interface CreateSavingsGoalInput extends SavingsGoalSettings {
  groupId: string
  eventId: string | null
  tracks: SavingsTracks
  currency: string | null
  /** One per form, so a save tried twice makes one goal. */
  requestId: string
}

export const savingsKeys = {
  all: ['potluck', 'savings'] as const,
  group: (groupId: string) => ['potluck', 'savings', groupId] as const,
}

function toPeople(value: unknown): SavingsPerson[] {
  return (value as { user_id: string; share_cents: number | null; saved: number | null }[]).map(
    (p) => ({ userId: p.user_id, shareCents: p.share_cents, saved: p.saved }),
  )
}

// Generated types call every returned column present; these can be null.
type Nullable<T> = { [K in keyof T]: T[K] | null }

function toGoal(row: GoalRow): SavingsGoal {
  const maybe: Nullable<GoalRow> = row
  return {
    id: row.id,
    eventId: maybe.event_id,
    name: row.name,
    tracks: row.tracks as SavingsTracks,
    currency: maybe.currency,
    targetCents: maybe.target_cents,
    split: row.split as SavingsSplit,
    dueOn: maybe.due_on,
    peopleOpen: row.people_open,
    totalOpen: row.total_open,
    isOrganizer: row.is_organizer,
    organizers: row.organizers,
    saved: maybe.saved,
    uncoveredCents: maybe.uncovered_cents ?? 0,
    people: toPeople(row.people),
  }
}

/** Every savings goal of a group as the viewer may see it, newest first. */
export async function fetchGroupSavings(
  client: PotluckClient,
  groupId: string,
): Promise<SavingsGoal[]> {
  const { data, error } = await client.rpc('group_savings_goals', { group_id: groupId })
  if (error) throw error
  return data.map(toGoal)
}

export const savingsQueries = {
  group: (client: PotluckClient, groupId: string) =>
    queryOptions({
      queryKey: savingsKeys.group(groupId),
      queryFn: () => fetchGroupSavings(client, groupId),
    }),
}

function settingsPayload(input: SavingsGoalSettings) {
  return {
    name: input.name,
    target_cents: input.targetCents,
    split: input.split,
    people: input.people.map((p) => ({
      user_id: p.userId,
      ...(input.split === 'exact' ? { share_cents: p.shareCents ?? 0 } : {}),
    })),
    due_on: input.dueOn,
    people_open: input.peopleOpen,
    total_open: input.totalOpen,
  }
}

/** Makes a goal and returns its id. */
export async function createSavingsGoal(
  client: PotluckClient,
  input: CreateSavingsGoalInput,
): Promise<string> {
  const { data, error } = await client.rpc('create_savings_goal', {
    payload: {
      ...settingsPayload(input),
      group_id: input.groupId,
      event_id: input.eventId,
      tracks: input.tracks,
      currency: input.currency,
      request_id: input.requestId,
    },
  })
  if (error) throw error
  return data
}

/**
 * Saves a goal's settings, all of them at once. Opening up numbers people entered for organizers
 * only raises `savings_reveal_unconfirmed` until it is sent again with `confirmReveal`.
 */
export async function updateSavingsGoal(
  client: PotluckClient,
  goalId: string,
  settings: SavingsGoalSettings,
  { confirmReveal = false }: { confirmReveal?: boolean } = {},
): Promise<void> {
  const { error } = await client.rpc('update_savings_goal', {
    goal_id: goalId,
    payload: { ...settingsPayload(settings), confirm_reveal: confirmReveal },
  })
  if (error) throw error
}

/**
 * Sets how far someone is. `goal` is the goal as it was on screen: the server refuses the number
 * (`savings_visibility_changed`) if more people could read it than the person was told.
 */
export async function setSavingsProgress(
  client: PotluckClient,
  goal: Pick<SavingsGoal, 'id' | 'peopleOpen' | 'totalOpen'>,
  saved: number,
  userId?: string,
): Promise<void> {
  const { error } = await client.rpc('set_savings_progress', {
    goal_id: goal.id,
    saved,
    people_open: goal.peopleOpen,
    total_open: goal.totalOpen,
    ...(userId ? { user_id: userId } : {}),
  })
  if (error) throw error
}

export async function deleteSavingsGoal(client: PotluckClient, goalId: string): Promise<void> {
  const { error } = await client.rpc('delete_savings_goal', { goal_id: goalId })
  if (error) throw error
}
