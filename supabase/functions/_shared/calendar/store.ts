// The sync engine's database side, through the service role: the calendar RPCs plus direct
// writes to calendar_sync_items and calendar_connections.calendar_id.
import type { adminClient } from '../admin.ts'
import type { CandidateRow } from './entries.ts'
import type { CalendarProvider } from './provider.ts'
import { removeRemote, type SyncItem, type SyncStore } from './sync.ts'

type Db = ReturnType<typeof adminClient>
type Result<T> = { data: T | null; error: { message: string } | null }

function must<T>({ data, error }: Result<T>): T | null {
  if (error) throw new Error(error.message)
  return data
}

// PostgREST caps a response at max_rows (1000): read every page, or plans past the cap would
// look undesired and be deleted from the calendar.
const PAGE = 1000
async function everyRow<T>(page: (from: number, to: number) => PromiseLike<Result<T[]>>) {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const batch = must(await page(from, from + PAGE - 1)) ?? []
    rows.push(...batch)
    if (batch.length < PAGE) return rows
  }
}

export async function refreshTokenOf(db: Db, connectionId: string): Promise<string | null> {
  return must(await db.rpc('calendar_refresh_token', { connection: connectionId })) as string | null
}

/**
 * Ends a connection: the Potluck calendar and the token at the provider, then the row (its delete
 * trigger drops the Vault secret; its sync items cascade). False, with the row kept, when
 * removeRemote says the calendar could not be deleted. Without provider credentials only the row
 * goes.
 */
export async function dropConnection(
  db: Db,
  provider: CalendarProvider | null,
  connection: { id: string; calendar_id: string | null },
): Promise<boolean> {
  if (provider) {
    const refreshToken = await refreshTokenOf(db, connection.id)
    if (!(await removeRemote(provider, refreshToken, connection.calendar_id))) return false
  }
  must(await db.from('calendar_connections').delete().eq('id', connection.id))
  return true
}

export function supabaseStore(db: Db): SyncStore {
  return {
    candidates: (userId, since) =>
      everyRow<CandidateRow>((from, to) =>
        db.rpc('calendar_events_for', { target: userId, since }).range(from, to),
      ),
    items: (connectionId) =>
      everyRow<SyncItem>((from, to) =>
        db
          .from('calendar_sync_items')
          .select('event_id, remote_id, content_hash')
          .eq('connection_id', connectionId)
          .order('event_id')
          .range(from, to),
      ),
    async saveItem(connectionId, item) {
      must(
        await db
          .from('calendar_sync_items')
          .upsert({ connection_id: connectionId, ...item, synced_at: new Date().toISOString() }),
      )
    },
    async deleteItem(connectionId, eventId) {
      must(
        await db
          .from('calendar_sync_items')
          .delete()
          .eq('connection_id', connectionId)
          .eq('event_id', eventId),
      )
    },
    async clearItems(connectionId) {
      must(await db.from('calendar_sync_items').delete().eq('connection_id', connectionId))
    },
    async saveCalendar(connectionId, calendarId) {
      must(
        await db
          .from('calendar_connections')
          .update({ calendar_id: calendarId })
          .eq('id', connectionId),
      )
    },
    refreshToken: (connectionId) => refreshTokenOf(db, connectionId),
    async finish(connectionId, version, calendarId, outcome, errorCode) {
      must(
        await db.rpc('calendar_sync_finish', {
          connection: connectionId,
          version,
          remote_calendar: calendarId,
          outcome,
          error_code: errorCode,
        }),
      )
    },
  }
}
