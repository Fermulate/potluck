// Pushes plans into users' calendars. Called each minute by the calendar-sync cron (through
// private.request_calendar_sync, only when the flag is on and a connection is dirty) with the
// shared secret. Answers 202 at once and syncs the claimed connections in the background; a run
// that dies leaves its lease to expire and the next claim repairs it.
import { adminClient } from '../_shared/admin.ts'
import { providerFromEnv } from '../_shared/calendar/providers.ts'
import { supabaseStore } from '../_shared/calendar/store.ts'
import { syncConnection, type ClaimedConnection } from '../_shared/calendar/sync.ts'
import { hasEdgeSecret, json } from '../_shared/http.ts'

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined

const appUrl = Deno.env.get('APP_URL') ?? 'https://potluck.fermulate.com'
const CLAIM = 20
const PARALLEL = 4

async function syncAll(claimed: ClaimedConnection[]) {
  const store = supabaseStore(adminClient())
  const env = Deno.env.toObject()
  const queue = [...claimed]
  const outcomes: Record<string, number> = {}
  const worker = async () => {
    for (let connection = queue.shift(); connection; connection = queue.shift()) {
      try {
        const provider = providerFromEnv(connection.provider, env)
        let outcome: string
        if (provider) {
          outcome = (await syncConnection({ connection, store, provider, appUrl })).outcome
        } else {
          // No credentials for this provider (yet): back off instead of holding the lease.
          outcome = 'retry'
          await store.finish(
            connection.id,
            connection.sync_version,
            connection.calendar_id,
            outcome,
            'calendar_not_configured',
          )
        }
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1
      } catch (err) {
        console.error(`calendar sync ${connection.id} failed: ${(err as Error).message}`)
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  return outcomes
}

Deno.serve(async (req) => {
  if (!hasEdgeSecret(req)) return json({ error: 'forbidden' }, 403)
  const { data, error } = await adminClient().rpc('calendar_sync_claim', { max_count: CLAIM })
  if (error) return json({ error: error.message }, 500)
  const claimed = (data ?? []) as ClaimedConnection[]
  const work = syncAll(claimed)
  // pg_net gives up after 5 seconds: answer now and keep syncing in the background.
  if (typeof EdgeRuntime !== 'undefined') {
    EdgeRuntime.waitUntil(work)
    return json({ claimed: claimed.length }, 202)
  }
  return json({ claimed: claimed.length, outcomes: await work })
})
