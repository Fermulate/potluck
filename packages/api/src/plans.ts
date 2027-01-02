/**
 * plans queries and mutations. Platform-neutral: no DOM imports.
 *
 * Every function takes the client first so web and mobile can pass their own.
 */
import { groupDisplayName } from '@potluck/core'
import { queryOptions } from '@tanstack/react-query'
import type { Database } from './database.types'
import type { PotluckClient } from './index'
import { fetchMyProfile, meKeys, type ProfileRow } from './me'
import { fetchAllPages } from './paging'

type Tables = Database['public']['Tables']
type Functions = Database['public']['Functions']

export type PlanEvent = Tables['events']['Row']
export type PlanEventStatus = Database['public']['Enums']['event_status']
export type RsvpStatus = Database['public']['Enums']['rsvp_status']
export type AvailabilityLevelDb = Database['public']['Enums']['availability_level']
export type PlanTimelineItem = Functions['my_timeline']['Returns'][number]
export type PlanBestSlot = Functions['best_slots']['Returns'][number]
export type PlanAvailabilityRow = Tables['availability']['Row']
export type PlanAvailabilityRequest = Tables['availability_requests']['Row']
export type PlanRsvp = Tables['event_rsvps']['Row']
export type PlanBusyBlock = Pick<
  Tables['busy_blocks']['Row'],
  'id' | 'starts_at' | 'ends_at' | 'source'
>
export type PlanComment = Pick<
  Tables['comments']['Row'],
  'id' | 'author_id' | 'body' | 'created_at' | 'event_id'
>

/** A group member as the planning screens need them. */
export interface PlanMember {
  userId: string
  role: Database['public']['Enums']['group_role']
  displayName: string
  avatarPath: string | null
  deleted: boolean
  /**
   * Someone who answered through a guest link, not a member. Screens that rank or show
   * availability add guests next to members; `userId` is then the guest id.
   */
  guest?: boolean
}

export interface PlanGroup {
  id: string
  name: string
  emoji: string | null
  color: string | null
  currency: string
  memberCount: number
}

export interface PlanProfile {
  id: string
  displayName: string
  timezone: string
  defaultCurrency: string
  locale: string
  avatarPath: string | null
}

/** One group's net for the viewer, in that group's currency. Positive means they are owed. */
export interface HomeBalance {
  groupId: string
  /** The group's name; a one-on-one tab goes by the friend ('' if they are unknown). */
  groupName: string
  /** A one-on-one tab between two friends. */
  isDirect: boolean
  groupEmoji: string | null
  currency: string
  netCents: number
}

/** Event with the group bits list screens show. */
export type PlanEventWithGroup = PlanEvent & {
  group: {
    name: string
    emoji: string | null
    color: string | null
    /** Only on a single plan: an archived group's plans are read only. */
    archived_at?: string | null
  } | null
}

/**
 * Error carrying the stable snake_case code the database raises (`event_not_polling`,
 * `not_allowed`, ...). The UI maps the code to a string.
 */
export class PlanError extends Error {
  readonly code: string
  constructor(code: string, details?: string) {
    super(details ? `${code}: ${details}` : code)
    this.name = 'PlanError'
    this.code = code
  }
}

function fail(error: { message: string; details?: string | null } | null): never {
  throw new PlanError(error?.message || 'unknown', error?.details ?? undefined)
}

export const plansKeys = {
  all: ['potluck', 'plans'] as const,
  timeline: (from: string, to: string) => ['potluck', 'plans', 'timeline', from, to] as const,
  timelineAll: () => ['potluck', 'plans', 'timeline'] as const,
  past: () => ['potluck', 'plans', 'past'] as const,
  /** The group picker on New plan. Under `groupKeys.all`, like the money picker. */
  myGroups: () => ['potluck', 'groups', 'picker', 'plans'] as const,
  homeBalances: (userId: string) => ['potluck', 'plans', 'home-balances', userId] as const,
  groupEvents: (groupId: string) => ['potluck', 'plans', 'group-events', groupId] as const,
  members: (groupId: string) => ['potluck', 'plans', 'members', groupId] as const,
  event: (eventId: string) => ['potluck', 'plans', 'event', eventId] as const,
  availability: (eventId: string) =>
    ['potluck', 'plans', 'event', eventId, 'availability'] as const,
  requests: (eventId: string) => ['potluck', 'plans', 'event', eventId, 'requests'] as const,
  rsvps: (eventId: string) => ['potluck', 'plans', 'event', eventId, 'rsvps'] as const,
  bestSlots: (eventId: string) => ['potluck', 'plans', 'event', eventId, 'best'] as const,
  comments: (eventId: string) => ['potluck', 'plans', 'event', eventId, 'comments'] as const,
  busy: (userId: string, from: string, to: string) =>
    ['potluck', 'plans', 'busy', userId, from, to] as const,
}

// Queries --------------------------------------------------------------------

function toPlanProfile(
  data: Pick<
    ProfileRow,
    'id' | 'display_name' | 'timezone' | 'default_currency' | 'locale' | 'avatar_path'
  >,
): PlanProfile {
  return {
    id: data.id,
    displayName: data.display_name,
    timezone: data.timezone,
    defaultCurrency: data.default_currency,
    locale: data.locale,
    avatarPath: data.avatar_path,
  }
}

export async function fetchMyTimeline(
  client: PotluckClient,
  range: { from: string; to: string },
): Promise<PlanTimelineItem[]> {
  const { data, error } = await client.rpc('my_timeline', { from: range.from, to: range.to })
  if (error) fail(error)
  return data ?? []
}

/** When a plan was, or for a poll that never got a time, when it would have been at the earliest. */
const whenItWas = (event: { starts_at: string | null; window_start: string }) =>
  Date.parse(event.starts_at ?? event.window_start)

/**
 * Events that already ended and ones called off at any point, newest first: by the time they were
 * locked in for, not by the days they were polled over, which can lie weeks before.
 */
export async function fetchPastEvents(
  client: PotluckClient,
  options: { before: string; limit?: number },
): Promise<PlanEventWithGroup[]> {
  const limit = options.limit ?? 20
  const [timed, calledOffPolls] = await Promise.all([
    client
      .from('events')
      .select('*, group:groups(name, emoji, color)')
      .or(`status.eq.cancelled,and(status.in.(scheduled,done),ends_at.lt.${options.before})`)
      .gt('starts_at', '1970-01-01')
      .order('starts_at', { ascending: false })
      .limit(limit),
    client
      .from('events')
      .select('*, group:groups(name, emoji, color)')
      .eq('status', 'cancelled')
      .is('starts_at', null)
      .order('window_start', { ascending: false })
      .limit(limit),
  ])
  if (timed.error) fail(timed.error)
  if (calledOffPolls.error) fail(calledOffPolls.error)
  return ([...(timed.data ?? []), ...(calledOffPolls.data ?? [])] as PlanEventWithGroup[])
    .sort((a, b) => whenItWas(b) - whenItWas(a))
    .slice(0, limit)
}

/** The viewer's groups (not direct 1:1 groups, not archived) with member counts. */
export async function fetchPlanGroups(client: PotluckClient): Promise<PlanGroup[]> {
  const { data, error } = await client
    .from('groups')
    .select('id, name, emoji, color, currency, is_direct, archived_at, group_members(count)')
    .eq('is_direct', false)
    .is('archived_at', null)
    .order('name')
  if (error) fail(error)
  return (data ?? []).map((g) => ({
    id: g.id,
    name: g.name,
    emoji: g.emoji,
    color: g.color,
    currency: g.currency,
    memberCount: (g.group_members as unknown as { count: number }[])[0]?.count ?? 0,
  }))
}

/** The viewer's net in every group they belong to (direct groups included). */
export async function fetchHomeBalances(
  client: PotluckClient,
  userId: string,
): Promise<HomeBalance[]> {
  const [balances, groups] = await Promise.all([
    client.from('group_balances').select('group_id, net_cents').eq('user_id', userId),
    client
      .from('groups')
      .select('id, name, emoji, currency, is_direct, group_members (profiles (id, display_name))'),
  ])
  if (balances.error) fail(balances.error)
  if (groups.error) fail(groups.error)
  const byId = new Map(groups.data.map((g) => [g.id, g]))
  const out: HomeBalance[] = []
  for (const row of balances.data) {
    const group = row.group_id ? byId.get(row.group_id) : undefined
    if (!group) continue
    const members = (group.group_members ?? []).flatMap((m) => (m.profiles ? [m.profiles] : []))
    out.push({
      groupId: group.id,
      groupName: groupDisplayName(
        { name: group.name, isDirect: group.is_direct, memberIds: members.map((p) => p.id) },
        userId,
        (id) => members.find((p) => p.id === id)?.display_name,
        '',
      ),
      isDirect: group.is_direct,
      groupEmoji: group.emoji,
      currency: group.currency,
      netCents: Number(row.net_cents ?? 0),
    })
  }
  return out
}

export async function fetchGroupEvents(
  client: PotluckClient,
  groupId: string,
): Promise<PlanEvent[]> {
  const { data, error } = await client
    .from('events')
    .select('*')
    .eq('group_id', groupId)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) fail(error)
  return data ?? []
}

export async function fetchPlanMembers(
  client: PotluckClient,
  groupId: string,
): Promise<PlanMember[]> {
  const { data, error } = await client
    .from('group_members')
    .select('user_id, role, joined_at, profile:profiles(display_name, avatar_path, deleted_at)')
    .eq('group_id', groupId)
    .order('joined_at')
  if (error) fail(error)
  return (data ?? []).map((m) => {
    const profile = m.profile as {
      display_name: string
      avatar_path: string | null
      deleted_at: string | null
    } | null
    return {
      userId: m.user_id,
      role: m.role,
      displayName: profile?.display_name ?? '',
      avatarPath: profile?.avatar_path ?? null,
      deleted: !!profile?.deleted_at,
    }
  })
}

export async function fetchPlanEvent(
  client: PotluckClient,
  eventId: string,
): Promise<PlanEventWithGroup> {
  const { data, error } = await client
    .from('events')
    .select('*, group:groups(name, emoji, color, archived_at)')
    .eq('id', eventId)
    .maybeSingle()
  if (error) fail(error)
  if (!data) throw new PlanError('event_not_found')
  return data as PlanEventWithGroup
}

export async function fetchEventAvailability(
  client: PotluckClient,
  eventId: string,
): Promise<PlanAvailabilityRow[]> {
  // A busy poll easily passes the response row cap; a cut off list would seed the painter
  // without some of the viewer's slots, and saving replaces them all.
  return fetchAllPages((from, to) =>
    client
      .from('availability')
      .select('event_id, user_id, slot_start, level')
      .eq('event_id', eventId)
      .order('user_id')
      .order('slot_start')
      .range(from, to),
  ).catch(fail)
}

export async function fetchAvailabilityRequests(
  client: PotluckClient,
  eventId: string,
): Promise<PlanAvailabilityRequest[]> {
  const { data, error } = await client
    .from('availability_requests')
    .select('*')
    .eq('event_id', eventId)
  if (error) fail(error)
  return data ?? []
}

export async function fetchEventRsvps(client: PotluckClient, eventId: string): Promise<PlanRsvp[]> {
  const { data, error } = await client.from('event_rsvps').select('*').eq('event_id', eventId)
  if (error) fail(error)
  return data ?? []
}

export async function fetchBestSlots(
  client: PotluckClient,
  eventId: string,
  limit = 5,
): Promise<PlanBestSlot[]> {
  const { data, error } = await client.rpc('best_slots', { event_id: eventId, limit })
  if (error) fail(error)
  return data ?? []
}

/** The viewer's own imported busy time overlapping [from, to). */
export async function fetchBusyBlocks(
  client: PotluckClient,
  range: { from: string; to: string },
): Promise<PlanBusyBlock[]> {
  const { data, error } = await client
    .from('busy_blocks')
    .select('id, starts_at, ends_at, source')
    .lt('starts_at', range.to)
    .gt('ends_at', range.from)
  if (error) fail(error)
  return data ?? []
}

export async function fetchEventComments(
  client: PotluckClient,
  eventId: string,
): Promise<PlanComment[]> {
  const { data, error } = await client
    .from('comments')
    .select('id, author_id, body, created_at, event_id')
    .eq('event_id', eventId)
    .is('deleted_at', null)
    .order('created_at')
    .limit(200)
  if (error) fail(error)
  return data ?? []
}

// Query options --------------------------------------------------------------

export const planQueries = {
  /** Same cache entry as the Me screen's profile, so one request serves both and edits show up. */
  profile: (client: PotluckClient, userId: string) =>
    queryOptions({
      queryKey: meKeys.profile(userId),
      queryFn: () => fetchMyProfile(client, userId),
      staleTime: 5 * 60_000,
      select: toPlanProfile,
    }),
  timeline: (client: PotluckClient, range: { from: string; to: string }) =>
    queryOptions({
      queryKey: plansKeys.timeline(range.from, range.to),
      queryFn: () => fetchMyTimeline(client, range),
    }),
  past: (client: PotluckClient, before: string) =>
    queryOptions({
      queryKey: plansKeys.past(),
      queryFn: () => fetchPastEvents(client, { before }),
    }),
  groups: (client: PotluckClient) =>
    queryOptions({ queryKey: plansKeys.myGroups(), queryFn: () => fetchPlanGroups(client) }),
  homeBalances: (client: PotluckClient, userId: string) =>
    queryOptions({
      queryKey: plansKeys.homeBalances(userId),
      queryFn: () => fetchHomeBalances(client, userId),
    }),
  groupEvents: (client: PotluckClient, groupId: string) =>
    queryOptions({
      queryKey: plansKeys.groupEvents(groupId),
      queryFn: () => fetchGroupEvents(client, groupId),
    }),
  members: (client: PotluckClient, groupId: string) =>
    queryOptions({
      queryKey: plansKeys.members(groupId),
      queryFn: () => fetchPlanMembers(client, groupId),
      staleTime: 60_000,
    }),
  event: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: plansKeys.event(eventId),
      queryFn: () => fetchPlanEvent(client, eventId),
    }),
  availability: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: plansKeys.availability(eventId),
      queryFn: () => fetchEventAvailability(client, eventId),
    }),
  requests: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: plansKeys.requests(eventId),
      queryFn: () => fetchAvailabilityRequests(client, eventId),
    }),
  rsvps: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: plansKeys.rsvps(eventId),
      queryFn: () => fetchEventRsvps(client, eventId),
    }),
  bestSlots: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: plansKeys.bestSlots(eventId),
      queryFn: () => fetchBestSlots(client, eventId),
    }),
  comments: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: plansKeys.comments(eventId),
      queryFn: () => fetchEventComments(client, eventId),
    }),
  busy: (client: PotluckClient, userId: string, range: { from: string; to: string }) =>
    queryOptions({
      queryKey: plansKeys.busy(userId, range.from, range.to),
      queryFn: () => fetchBusyBlocks(client, range),
      staleTime: 5 * 60_000,
    }),
}

// Mutations ------------------------------------------------------------------

export interface CreatePlanInput {
  group_id: string
  title: string
  description: string | null
  location: string | null
  emoji: string | null
  window_start: string
  window_end: string
  day_start_minute: number
  day_end_minute: number
  slot_minutes: number
  duration_minutes: number
  min_attendees: number
  rsvp_deadline: string | null
  /** IANA zone the window and daily hours are in (the creator's zone). */
  timezone: string
}

/**
 * Starts a poll and asks `ask` for their times, in one go: each of them hears about it once. With
 * an `id` (made once per draft), trying again after a lost reply returns the plan already made.
 */
export async function createPlanEvent(
  client: PotluckClient,
  input: CreatePlanInput & { id?: string },
  ask: string[] = [],
): Promise<PlanEvent> {
  const { data, error } = await client.rpc('create_event', { payload: { ...input }, ask })
  if (error) fail(error)
  return data
}

/** Everything about a plan that can change once its poll is open. */
export interface PlanDetailsInput {
  title: string
  description: string | null
  location: string | null
}

/** Changes what a plan is called, where it is and its details. Organizer, owner and admins. */
export async function updatePlanDetails(
  client: PotluckClient,
  eventId: string,
  details: PlanDetailsInput,
): Promise<PlanEvent> {
  const { data, error } = await client
    .from('events')
    .update(details)
    .eq('id', eventId)
    .select('*')
    .maybeSingle()
  if (error) fail(error)
  // Row level security hides the row from an update rather than refusing it.
  if (!data) throw new PlanError('not_allowed')
  return data
}

/** Asks people to add their times. `userIds` null or empty asks everyone who has not answered. */
export async function requestAvailability(
  client: PotluckClient,
  eventId: string,
  userIds: string[] | null,
): Promise<number> {
  const { data, error } = await client.rpc('request_availability', {
    event_id: eventId,
    ...(userIds && userIds.length ? { user_ids: userIds } : {}),
  })
  if (error) fail(error)
  return data ?? 0
}

/** Replaces the viewer's availability for an event. */
export async function setAvailability(
  client: PotluckClient,
  eventId: string,
  slots: { slot_start: string; level: AvailabilityLevelDb }[],
): Promise<number> {
  const { data, error } = await client.rpc('set_availability', { event_id: eventId, slots })
  if (error) fail(error)
  return data ?? 0
}

export async function scheduleEvent(
  client: PotluckClient,
  eventId: string,
  startsAt: string,
): Promise<PlanEvent> {
  const { data, error } = await client.rpc('schedule_event', {
    event_id: eventId,
    starts_at: startsAt,
  })
  if (error) fail(error)
  return data as PlanEvent
}

export async function cancelEvent(client: PotluckClient, eventId: string): Promise<PlanEvent> {
  const { data, error } = await client.rpc('cancel_event', { event_id: eventId })
  if (error) fail(error)
  return data as PlanEvent
}

export async function setRsvp(
  client: PotluckClient,
  eventId: string,
  userId: string,
  status: RsvpStatus,
): Promise<void> {
  // Clients may only update `status`, so an upsert (which rewrites the key columns) is not
  // allowed: update first, insert when there was nothing to update.
  const updated = await client
    .from('event_rsvps')
    .update({ status })
    .eq('event_id', eventId)
    .eq('user_id', userId)
    .select('event_id')
  if (updated.error) fail(updated.error)
  if (updated.data.length > 0) return
  const { error } = await client
    .from('event_rsvps')
    .insert({ event_id: eventId, user_id: userId, status })
  if (error) fail(error)
}

export async function addEventComment(
  client: PotluckClient,
  input: { eventId: string; body: string },
): Promise<PlanComment> {
  // group_id and author_id are filled on the server; clients may only send these columns.
  const row = { event_id: input.eventId, body: input.body } as Tables['comments']['Insert']
  const { data, error } = await client
    .from('comments')
    .insert(row)
    .select('id, author_id, body, created_at, event_id')
    .single()
  if (error) fail(error)
  return data
}

// Guest links -----------------------------------------------------------------
// People without an account add their times through a shareable link (ADR 16). Members read
// links, guests and guest slots straight from the tables; guests go through two anon RPCs.

export type GuestLink = Tables['event_guest_links']['Row']
export type GuestLinkTtl = '24h' | '7d' | '30d'
export type GuestSlotRow = Tables['event_guest_availability']['Row']

/** Someone who answered through a guest link, as members see them (never the token hash). */
export interface EventGuest {
  id: string
  link_id: string
  display_name: string
  created_at: string
}

export type GuestLinkStatus =
  'open' | 'full' | 'scheduled' | 'removed' | 'revoked' | 'expired' | 'archived' | 'closed'

/** One cell of the heatmap a guest sees: counts only, never who. */
export interface GuestHeatCell {
  slot_start: string
  yes: number
  maybe: number
}

// A type, not an interface, so it fits the Json argument of the RPC.
export type GuestSlot = {
  slot_start: string
  level: AvailabilityLevelDb
}

/** The plan as a guest link shows it. `plan` is null unless the link is open or full. */
export interface GuestLinkPreview {
  status: GuestLinkStatus
  plan: {
    title: string
    emoji: string | null
    groupEmoji: string | null
    hostName: string | null
    timezone: string
    window_start: string
    window_end: string
    day_start_minute: number
    day_end_minute: number
    slot_minutes: number
    duration_minutes: number
    expiresAt: string
    maxGuests: number
    guestCount: number
  } | null
  /** People who have answered so far (members and guests); null unless open. */
  respondents: number | null
  /** The visitor's own answer when their token matches a guest of this link. */
  mine: { name: string; slots: GuestSlot[] } | null
  /** Counts per slot from everyone; null unless open. */
  heat: GuestHeatCell[] | null
  /** The time the group picked, when the status is `scheduled` (only for a guest who answered). */
  scheduled: {
    title: string
    emoji: string | null
    groupEmoji: string | null
    hostName: string | null
    timezone: string
    startsAt: string
    endsAt: string
    /** The visitor's name as they answered through this link. */
    myName: string
  } | null
}

const GUEST_STATUSES: readonly GuestLinkStatus[] = [
  'open',
  'full',
  'scheduled',
  'removed',
  'revoked',
  'expired',
  'archived',
  'closed',
]

export const guestKeys = {
  links: (eventId: string) => [...plansKeys.event(eventId), 'guest-links'] as const,
  guests: (eventId: string) => [...plansKeys.event(eventId), 'guests'] as const,
  slots: (eventId: string) => [...plansKeys.event(eventId), 'guest-slots'] as const,
  preview: (code: string) => ['potluck', 'guest-link', code] as const,
}

/** Links on a plan that still work (not revoked, not expired), newest first. */
export async function fetchGuestLinks(
  client: PotluckClient,
  eventId: string,
  now: Date = new Date(),
): Promise<GuestLink[]> {
  const { data, error } = await client
    .from('event_guest_links')
    .select('*')
    .eq('event_id', eventId)
    .is('revoked_at', null)
    .gt('expires_at', now.toISOString())
    .order('created_at', { ascending: false })
  if (error) fail(error)
  return data ?? []
}

export async function fetchEventGuests(
  client: PotluckClient,
  eventId: string,
): Promise<EventGuest[]> {
  const { data, error } = await client
    .from('event_guests')
    .select('id, link_id, display_name, created_at')
    .eq('event_id', eventId)
    .order('created_at')
    .order('id')
  if (error) fail(error)
  return data ?? []
}

export async function fetchGuestSlots(
  client: PotluckClient,
  eventId: string,
): Promise<GuestSlotRow[]> {
  return fetchAllPages((from, to) =>
    client
      .from('event_guest_availability')
      .select('guest_id, event_id, slot_start, level')
      .eq('event_id', eventId)
      .order('guest_id')
      .order('slot_start')
      .range(from, to),
  ).catch(fail)
}

export async function createGuestLink(
  client: PotluckClient,
  input: { eventId: string; ttl: GuestLinkTtl; maxGuests: number },
): Promise<GuestLink> {
  const { data, error } = await client.rpc('create_guest_link', {
    event_id: input.eventId,
    ttl: input.ttl,
    max_guests: input.maxGuests,
  })
  if (error) fail(error)
  return data
}

export async function revokeGuestLink(client: PotluckClient, linkId: string): Promise<void> {
  const { error } = await client.rpc('revoke_guest_link', { link_id: linkId })
  if (error) fail(error)
}

export async function removeGuestAnswer(client: PotluckClient, guestId: string): Promise<void> {
  const { error } = await client.rpc('remove_guest_answer', { guest_id: guestId })
  if (error) fail(error)
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function guestSlots(value: unknown): GuestSlot[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const s = record(item)
    return { slot_start: String(s.slot_start), level: s.level === 'maybe' ? 'maybe' : 'yes' }
  })
}

function heatCells(value: unknown): GuestHeatCell[] | null {
  if (!Array.isArray(value)) return null
  return value.map((item) => {
    const c = record(item)
    return {
      slot_start: String(c.slot_start),
      yes: Number(c.yes) || 0,
      maybe: Number(c.maybe) || 0,
    }
  })
}

/** Public: works signed out. Throws `guest_link_not_found` for an unknown code. */
export async function fetchGuestLinkPreview(
  client: PotluckClient,
  code: string,
  token: string | null,
): Promise<GuestLinkPreview> {
  const { data, error } = await client.rpc('guest_link_preview', {
    code,
    ...(token ? { token } : {}),
  })
  if (error) fail(error)
  const row = data?.[0]
  if (!row) throw new PlanError('guest_link_not_found')
  const status = GUEST_STATUSES.find((s) => s === row.status) ?? 'closed'
  // Closed links come back with every plan column null, whatever the generated type says.
  const plan =
    (status === 'open' || status === 'full') && row.title
      ? {
          title: row.title,
          emoji: row.emoji ?? null,
          groupEmoji: row.group_emoji ?? null,
          hostName: row.host_name ?? null,
          timezone: row.timezone,
          window_start: row.window_start,
          window_end: row.window_end,
          day_start_minute: row.day_start_minute,
          day_end_minute: row.day_end_minute,
          slot_minutes: row.slot_minutes,
          duration_minutes: row.duration_minutes,
          expiresAt: row.expires_at,
          maxGuests: row.max_guests,
          guestCount: row.guest_count,
        }
      : null
  return {
    status,
    plan,
    respondents: row.respondents ?? null,
    mine: plan && row.my_name ? { name: row.my_name, slots: guestSlots(row.my_slots) } : null,
    heat: heatCells(row.heat),
    scheduled:
      status === 'scheduled' && row.title && row.starts_at && row.ends_at && row.my_name
        ? {
            title: row.title,
            emoji: row.emoji ?? null,
            groupEmoji: row.group_emoji ?? null,
            hostName: row.host_name ?? null,
            timezone: row.timezone,
            startsAt: row.starts_at,
            endsAt: row.ends_at,
            myName: row.my_name,
          }
        : null,
  }
}

/**
 * Adds or replaces a guest's answer. With no token (or one the link does not know) the server
 * makes a new guest and returns their token; keep it to edit later.
 */
export async function setGuestAvailability(
  client: PotluckClient,
  input: { code: string; name: string; token: string | null; slots: GuestSlot[] },
): Promise<{ token: string; saved: number }> {
  const { data, error } = await client.rpc('set_guest_availability', {
    code: input.code,
    name: input.name,
    // An empty token is one the link does not know, so the server makes a new guest.
    token: input.token ?? '',
    slots: input.slots,
  })
  if (error) fail(error)
  const row = data?.[0]
  if (!row) throw new PlanError('unknown')
  return { token: row.guest_token, saved: row.saved }
}

export const guestQueries = {
  links: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: guestKeys.links(eventId),
      queryFn: () => fetchGuestLinks(client, eventId),
    }),
  guests: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: guestKeys.guests(eventId),
      queryFn: () => fetchEventGuests(client, eventId),
    }),
  slots: (client: PotluckClient, eventId: string) =>
    queryOptions({
      queryKey: guestKeys.slots(eventId),
      queryFn: () => fetchGuestSlots(client, eventId),
    }),
  preview: (client: PotluckClient, code: string, token: string | null) =>
    queryOptions({
      queryKey: [...guestKeys.preview(code), token ?? ''] as const,
      queryFn: () => fetchGuestLinkPreview(client, code, token),
      // An unknown code stays unknown.
      retry: (count: number, error: unknown) =>
        !(error instanceof PlanError && error.code === 'guest_link_not_found') && count < 2,
    }),
}
