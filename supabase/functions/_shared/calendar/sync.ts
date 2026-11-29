// The calendar sync engine: a reconcile of what should be in the user's calendar against what we
// last pushed there. Every step derives from current state, so a run that died anywhere is
// repaired by the next one. No Deno APIs, so the tests run under Node too.
import { sha256Hex } from './crypto.ts'
import { toEntries, type CandidateRow } from './entries.ts'
import { ProviderError, type CalendarProvider, type Grant, type RemoteEvent } from './provider.ts'

/** One row of public.calendar_sync_claim. */
export interface ClaimedConnection {
  id: string
  user_id: string
  calendar_id: string | null
  created_at: string
  sync_version: number
  timezone: string
  locale: string
}

/** One row of public.calendar_sync_items: what we last pushed for a plan. */
export interface SyncItem {
  event_id: string
  remote_id: string
  content_hash: string
}

export type Outcome = 'ok' | 'retry' | 'reconnect'

/** The database side of a run. */
export interface SyncStore {
  candidates(userId: string, since: string): Promise<CandidateRow[]>
  items(connectionId: string): Promise<SyncItem[]>
  saveItem(connectionId: string, item: SyncItem): Promise<void>
  deleteItem(connectionId: string, eventId: string): Promise<void>
  clearItems(connectionId: string): Promise<void>
  saveCalendar(connectionId: string, calendarId: string): Promise<void>
  refreshToken(connectionId: string): Promise<string | null>
  finish(
    connectionId: string,
    version: number,
    calendarId: string | null,
    outcome: Outcome,
    errorCode: string | null,
  ): Promise<void>
}

export interface Desired extends RemoteEvent {
  eventId: string
  hash: string
}

export type Change =
  | { kind: 'put'; desired: Desired; known: boolean }
  | { kind: 'delete'; eventId: string; remoteId: string }

/** Put every desired plan that is new or changed; delete every pushed plan no longer desired. */
export function planChanges(desired: readonly Desired[], items: readonly SyncItem[]): Change[] {
  const pushed = new Map(items.map((item) => [item.event_id, item]))
  const wanted = new Set(desired.map((d) => d.eventId))
  const puts: Change[] = desired
    .filter((d) => pushed.get(d.eventId)?.content_hash !== d.hash)
    .map((d) => ({ kind: 'put', desired: d, known: pushed.has(d.eventId) }))
  const deletes: Change[] = items
    .filter((item) => !wanted.has(item.event_id))
    .map((item) => ({ kind: 'delete', eventId: item.event_id, remoteId: item.remote_id }))
  return [...puts, ...deletes]
}

/** Plans this far before the connection was made are never synced, and never age out. */
const LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000
export const CALENDAR_NAME = 'Potluck'

export interface SyncDeps {
  connection: ClaimedConnection
  store: SyncStore
  provider: CalendarProvider
  appUrl: string
}

export interface SyncResult {
  outcome: Outcome
  calendarId: string | null
  errorCode: string | null
}

async function run(
  { connection, store, provider, appUrl }: SyncDeps,
  state: { calendarId: string | null },
) {
  const refreshToken = await store.refreshToken(connection.id)
  if (!refreshToken) throw new ProviderError('auth', 'no_refresh_token')
  const { accessToken: token } = await provider.refresh(refreshToken)

  let items: SyncItem[]
  if (state.calendarId) {
    try {
      await provider.checkCalendar(token, state.calendarId)
    } catch (err) {
      if (!(err instanceof ProviderError && err.kind === 'gone')) throw err
      state.calendarId = null
    }
  }
  if (!state.calendarId) {
    // Forget the old calendar's items first: a run that dies after making the new calendar must
    // not leave its id next to items that were never pushed there. The id is then recorded at
    // once, so a run that dies after this does not make a second calendar.
    await store.clearItems(connection.id)
    state.calendarId = await provider.createCalendar(token, {
      name: CALENDAR_NAME,
      timeZone: connection.timezone,
    })
    await store.saveCalendar(connection.id, state.calendarId)
    items = []
  } else {
    items = await store.items(connection.id)
  }
  const calendarId = state.calendarId

  const since = new Date(new Date(connection.created_at).getTime() - LOOKBACK_MS).toISOString()
  const entries = toEntries(
    await store.candidates(connection.user_id, since),
    appUrl,
    connection.locale,
  ).filter((entry) => entry.status !== 'cancelled')
  const desired = await Promise.all(
    entries.map(async (entry): Promise<Desired> => {
      const event = provider.render(entry)
      return { ...event, eventId: entry.id, hash: await sha256Hex(JSON.stringify(event.body)) }
    }),
  )

  // A plan the provider refuses is left for the next run; the other changes still go through.
  let refused: ProviderError | null = null
  for (const change of planChanges(desired, items)) {
    try {
      if (change.kind === 'put') {
        await provider.putEvent(token, calendarId, change.desired, change.known)
        await store.saveItem(connection.id, {
          event_id: change.desired.eventId,
          remote_id: change.desired.remoteId,
          content_hash: change.desired.hash,
        })
      } else {
        try {
          await provider.deleteEvent(token, calendarId, change.remoteId)
        } catch (err) {
          if (!(err instanceof ProviderError && err.kind === 'gone')) throw err
        }
        await store.deleteItem(connection.id, change.eventId)
      }
    } catch (err) {
      if (!(err instanceof ProviderError && err.kind === 'rejected')) throw err
      refused ??= err
    }
  }
  if (refused) throw refused
}

/** Runs one claimed connection to the end and records the outcome. */
export async function syncConnection(deps: SyncDeps): Promise<SyncResult> {
  const state = { calendarId: deps.connection.calendar_id }
  let result: SyncResult
  try {
    await run(deps, state)
    result = { outcome: 'ok', calendarId: state.calendarId, errorCode: null }
  } catch (err) {
    const outcome: Outcome =
      err instanceof ProviderError && err.kind === 'auth' ? 'reconnect' : 'retry'
    const errorCode = err instanceof ProviderError ? err.code : 'internal'
    result = { outcome, calendarId: state.calendarId, errorCode }
  }
  await deps.store.finish(
    deps.connection.id,
    deps.connection.sync_version,
    result.calendarId,
    result.outcome,
    result.errorCode,
  )
  return result
}

/**
 * On disconnect and account closing: delete the Potluck calendar, then revoke the token. False
 * when the calendar could not be deleted for any reason but a refused token or a calendar already
 * gone (an outage, a rate limit, the network, a client secret Google refuses): nothing is revoked,
 * and the caller can keep the token so the person can try again.
 */
export async function removeRemote(
  provider: CalendarProvider,
  refreshToken: string | null,
  calendarId: string | null,
): Promise<boolean> {
  if (!refreshToken) return true
  if (calendarId) {
    try {
      const { accessToken } = await provider.refresh(refreshToken)
      await provider.deleteCalendar(accessToken, calendarId)
    } catch (err) {
      // Only a refused token (auth) or a calendar already gone means nothing is left to remove.
      // Anything else (an outage, a misconfigured client secret) keeps the token for another try.
      if (!(err instanceof ProviderError && (err.kind === 'auth' || err.kind === 'gone'))) {
        return false
      }
    }
  }
  try {
    await provider.revoke(refreshToken)
  } catch {
    // Revoked already.
  }
  return true
}

export type GrantCheck =
  | { ok: true; refreshToken: string; email: string | null }
  | { ok: false; error: 'calendar_scope_missing' }

/**
 * A connect is usable only with the calendar scope and a refresh token. Anything less is revoked
 * at once, so a half grant never lingers in the user's Google account.
 */
export async function acceptGrant(provider: CalendarProvider, grant: Grant): Promise<GrantCheck> {
  if (grant.refreshToken && grant.scopes.includes(provider.calendarScope)) {
    return { ok: true, refreshToken: grant.refreshToken, email: grant.email }
  }
  try {
    await provider.revoke(grant.refreshToken ?? grant.accessToken)
  } catch {
    // Nothing to undo.
  }
  return { ok: false, error: 'calendar_scope_missing' }
}
