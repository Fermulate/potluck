// Which plans go in a user's calendar, and how they look there. The .ics feed and Google sync
// both read public.calendar_events_for and apply this rule, so they always agree.
// No Deno APIs, so the tests run under Node too.

export type PlanStatus = 'scheduled' | 'done' | 'cancelled'
export type Rsvp = 'going' | 'maybe' | 'declined'

/** One row of public.calendar_events_for. */
export interface CandidateRow {
  id: string
  title: string
  description: string | null
  location: string | null
  starts_at: string
  ends_at: string | null
  duration_minutes: number
  timezone: string
  status: PlanStatus
  updated_at: string
  group_name: string
  rsvp: Rsvp | null
}

export type EntryStatus = 'confirmed' | 'tentative' | 'cancelled'

// The line naming the plan's group, per language, keyed by the reader's `profiles.locale`. The
// app's strings live in packages/i18n; edge functions only ship what is under supabase/functions.
const GROUP_LINE: Record<string, string> = {
  en: 'Group: {name}',
  de: 'Gruppe: {name}',
  es: 'Grupo: {name}',
  fr: 'Groupe : {name}',
  pt: 'Grupo: {name}',
}

/** "Group: Taco club" in a profile locale ("es", "pt-BR"), English when we do not speak it. */
function groupLine(name: string, locale: string | null | undefined): string {
  const base = (locale ?? 'en').toLowerCase().split(/[-_]/)[0] ?? 'en'
  return (GROUP_LINE[base] ?? GROUP_LINE.en!).replace('{name}', () => name)
}

export interface CalendarEntry {
  /** The plan's id. */
  id: string
  title: string
  description: string | null
  location: string | null
  /** ISO instants in UTC. */
  start: string
  end: string
  /** The zone the plan was made in, as stored (`events.timezone`). */
  timezone: string
  status: EntryStatus
  updatedAt: string
  /** The plan's group, in the reader's language: "Group: Taco club". */
  groupLine: string
  url: string
}

/**
 * Declined plans are left out. Called off plans stay, as cancelled (the feed shows them that way;
 * Google sync removes them). A maybe is tentative; going, no answer and done plans are confirmed.
 * A plan with no end lasts its duration. locale is the reader's `profiles.locale`.
 */
export function toEntries(
  rows: readonly CandidateRow[],
  appUrl: string,
  locale: string | null | undefined,
): CalendarEntry[] {
  return rows
    .filter((row) => row.rsvp !== 'declined')
    .map((row) => {
      const start = new Date(row.starts_at)
      const end = row.ends_at
        ? new Date(row.ends_at)
        : new Date(start.getTime() + row.duration_minutes * 60_000)
      return {
        id: row.id,
        title: row.title,
        description: row.description,
        location: row.location,
        start: start.toISOString(),
        end: end.toISOString(),
        timezone: row.timezone,
        status:
          row.status === 'cancelled'
            ? 'cancelled'
            : row.rsvp === 'maybe'
              ? 'tentative'
              : 'confirmed',
        updatedAt: new Date(row.updated_at).toISOString(),
        groupLine: groupLine(row.group_name, locale),
        url: `${appUrl.replace(/\/$/, '')}/plans/${row.id}`,
      }
    })
}
