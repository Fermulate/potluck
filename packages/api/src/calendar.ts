/**
 * Calendar sync: the caller's linked calendar accounts, and the `calendar-connect` edge function
 * that links and unlinks them. Tokens never reach the client; it only sees that a link exists.
 * Platform-neutral: no DOM imports.
 */
import { queryOptions } from '@tanstack/react-query'
import { invokeWithCodes } from './account'
import type { PotluckClient } from './index'

export interface CalendarConnection {
  id: string
  provider: string
  account_email: string | null
  /** `reconnect`: the provider stopped accepting Potluck's access, so syncing paused. */
  status: 'active' | 'reconnect'
  last_synced_at: string | null
  created_at: string
}

export const calendarConnectionKeys = {
  all: (userId: string) => ['potluck', 'me', 'calendar-connections', userId] as const,
}

export async function fetchCalendarConnections(
  client: PotluckClient,
  userId: string,
): Promise<CalendarConnection[]> {
  const { data, error } = await client
    .from('calendar_connections')
    .select('id, provider, account_email, status, last_synced_at, created_at')
    .eq('user_id', userId)
    .order('created_at')
  if (error) throw error
  return (data ?? []).map((row) => ({
    ...row,
    status: row.status === 'reconnect' ? 'reconnect' : 'active',
  }))
}

export const calendarConnectionsQueryOptions = (client: PotluckClient, userId: string) =>
  queryOptions({
    queryKey: calendarConnectionKeys.all(userId),
    queryFn: () => fetchCalendarConnections(client, userId),
  })

/** Google's consent page to send the browser to. `state` comes back on the redirect. */
export async function startCalendarConnect(client: PotluckClient): Promise<string> {
  const { url } = await invokeWithCodes<{ url: string }>(client, 'calendar-connect', {
    action: 'start',
  })
  return url
}

/** Finishes a connect with what Google put on the redirect. Returns the linked email. */
export async function finishCalendarConnect(
  client: PotluckClient,
  code: string,
  state: string,
): Promise<string | null> {
  const { email } = await invokeWithCodes<{ email: string | null }>(client, 'calendar-connect', {
    action: 'finish',
    code,
    state,
  })
  return email
}

/**
 * Removes the Potluck calendar from the Google account, revokes Potluck's access and forgets the
 * link. Throws `calendar_provider_error`, with the link kept, while Google cannot be reached.
 */
export async function disconnectCalendar(client: PotluckClient): Promise<void> {
  await invokeWithCodes(client, 'calendar-connect', { action: 'disconnect' })
}
