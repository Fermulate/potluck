/**
 * Calendar sync: the caller's linked calendar accounts, and the `calendar-connect` edge function
 * that links and unlinks them. Tokens never reach the client; it only sees that a link exists.
 * Platform-neutral: no DOM imports.
 */
import { queryOptions } from '@tanstack/react-query'
import { invokeWithCodes } from './account'
import type { PotluckClient } from './index'

/** Providers with push sync. Apple and Outlook use the `.ics` feed instead. */
export type CalendarProvider = 'google'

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

/** The provider's consent page to send the browser to. `state` comes back on the redirect. */
export async function startCalendarConnect(
  client: PotluckClient,
  provider: CalendarProvider,
): Promise<string> {
  const { url } = await invokeWithCodes<{ url: string }>(client, 'calendar-connect', {
    action: 'start',
    provider,
  })
  return url
}

/** Finishes a connect with what the provider put on the redirect. Returns the linked email. */
export async function finishCalendarConnect(
  client: PotluckClient,
  provider: CalendarProvider,
  code: string,
  state: string,
): Promise<string | null> {
  const { email } = await invokeWithCodes<{ email: string | null }>(client, 'calendar-connect', {
    action: 'finish',
    provider,
    code,
    state,
  })
  return email
}

/** Removes the Potluck calendar from the account, revokes Potluck's access and forgets the link. */
export async function disconnectCalendar(
  client: PotluckClient,
  provider: CalendarProvider,
): Promise<void> {
  await invokeWithCodes(client, 'calendar-connect', { action: 'disconnect', provider })
}
