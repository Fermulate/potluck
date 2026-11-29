// Provider registry, keyed by the provider id stored in calendar_connections.provider.
// An id with no adapter here, or an adapter without its credentials, is never connectable.
// No Deno APIs, so the tests run under Node too.
import { googleProvider } from './google.ts'
import type { CalendarProvider } from './provider.ts'

type Env = Record<string, string | undefined>

const registry: Record<string, (env: Env, http: typeof fetch) => CalendarProvider | null> = {
  google: (env, http) =>
    env.GOOGLE_CALENDAR_CLIENT_ID && env.GOOGLE_CALENDAR_CLIENT_SECRET
      ? googleProvider({
          clientId: env.GOOGLE_CALENDAR_CLIENT_ID,
          clientSecret: env.GOOGLE_CALENDAR_CLIENT_SECRET,
          fetch: http,
        })
      : null,
}

export function providerFromEnv(
  id: unknown,
  env: Env,
  http: typeof fetch = fetch,
): CalendarProvider | null {
  return typeof id === 'string' && Object.hasOwn(registry, id) ? registry[id]!(env, http) : null
}
