// Google Calendar adapter. Least scope: calendar.app.created only reaches calendars Potluck made.
// Contracts: OAuth web server flow with PKCE
// (developers.google.com/identity/protocols/oauth2/web-server, .../native-app), Calendar v3
// reference and error guide (developers.google.com/workspace/calendar/api/guides/errors).
// No Deno APIs, so the tests run under Node too.
import type { CalendarEntry } from './entries.ts'
import { ProviderError, type CalendarProvider, type Grant, type RemoteEvent } from './provider.ts'

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
export const GOOGLE_API_URL = 'https://www.googleapis.com/calendar/v3'
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created'
const SCOPES = ['openid', 'email', GOOGLE_CALENDAR_SCOPE]

// 403 and 429 reasons that mean "slow down", not "you may not".
const RATE_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
  'dailyLimitExceeded',
])

export interface GoogleConfig {
  clientId: string
  clientSecret: string
  fetch?: typeof fetch
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const body = await res.json()
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** A 4xx that names no other kind: this request is refused, however often it is sent. */
const refusal = (status: number) => (status >= 400 && status < 500 ? 'rejected' : 'retry')

/** Token and revoke endpoints answer OAuth errors: { error: 'invalid_grant', ... }. */
async function tokenError(res: Response): Promise<ProviderError> {
  const body = await readJson(res)
  if (body.error === 'invalid_grant') return new ProviderError('auth', 'invalid_grant')
  if (res.status === 429) return new ProviderError('retry', 'rate_limited')
  return new ProviderError(
    refusal(res.status),
    `token_${typeof body.error === 'string' ? body.error : res.status}`,
  )
}

/** Calendar API errors: { error: { code, errors: [{ domain, reason }] } }. */
async function apiError(res: Response): Promise<ProviderError> {
  if (res.status === 404 || res.status === 410)
    return new ProviderError('gone', `http_${res.status}`)
  if (res.status === 429) return new ProviderError('retry', 'rate_limited')
  if (res.status === 403) {
    const error = (await readJson(res)).error as { errors?: { domain?: string; reason?: string }[] }
    const details = Array.isArray(error?.errors) ? error.errors : []
    const limited = details.some(
      (d) => d.domain === 'usageLimits' || (d.reason !== undefined && RATE_REASONS.has(d.reason)),
    )
    return limited
      ? new ProviderError('retry', 'rate_limited')
      : new ProviderError('auth', 'forbidden')
  }
  // 401: the access token stopped working mid run; the next run starts with a fresh one.
  return new ProviderError(res.status === 401 ? 'retry' : refusal(res.status), `http_${res.status}`)
}

/**
 * Google takes IANA zone names only. Postgres also keeps forms such as "UTC+3": those are left
 * out, and the instant in dateTime still says when.
 */
function ianaZone(zone: string): string | undefined {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone
    return /^[A-Za-z]/.test(name) ? name : undefined
  } catch {
    return undefined
  }
}

/** The email claim of an id_token. It came straight from Google's token endpoint over TLS. */
function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null
  const part = idToken.split('.')[1]
  if (!part) return null
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), (c) =>
      c.charCodeAt(0),
    )
    const email = (JSON.parse(new TextDecoder().decode(bytes)) as { email?: unknown }).email
    return typeof email === 'string' ? email : null
  } catch {
    return null
  }
}

/** Google event ids are base32hex (a-v, 0-9), 5 to 1024 long: a uuid without dashes is one. */
export function googleEventId(planId: string): string {
  return planId.replace(/-/g, '').toLowerCase()
}

/** The adapter when both edge function secrets are set. Without them nothing connects or syncs. */
export function googleFromEnv(env: Record<string, string | undefined>): CalendarProvider | null {
  return env.GOOGLE_CALENDAR_CLIENT_ID && env.GOOGLE_CALENDAR_CLIENT_SECRET
    ? googleProvider({
        clientId: env.GOOGLE_CALENDAR_CLIENT_ID,
        clientSecret: env.GOOGLE_CALENDAR_CLIENT_SECRET,
      })
    : null
}

export function googleProvider(config: GoogleConfig): CalendarProvider {
  const http = config.fetch ?? fetch

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await http(url, init)
    } catch {
      throw new ProviderError('retry', 'network')
    }
  }

  async function token(params: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await send(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...params,
      }),
    })
    if (!res.ok) throw await tokenError(res)
    return readJson(res)
  }

  function api(accessToken: string, method: string, path: string, body?: unknown) {
    return send(`${GOOGLE_API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  async function ok(res: Response): Promise<Response> {
    if (!res.ok) throw await apiError(res)
    return res
  }

  const calendarPath = (calendarId: string) => `/calendars/${encodeURIComponent(calendarId)}`

  return {
    id: 'google',
    calendarScope: GOOGLE_CALENDAR_SCOPE,

    authorizeUrl({ redirectUri, state, codeChallenge }) {
      const params = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      })
      return `${GOOGLE_AUTH_URL}?${params}`
    },

    async exchangeCode({ code, codeVerifier, redirectUri }): Promise<Grant> {
      const body = await token({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      })
      if (typeof body.access_token !== 'string') throw new ProviderError('retry', 'token_malformed')
      return {
        accessToken: body.access_token,
        refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
        scopes: typeof body.scope === 'string' ? body.scope.split(' ').filter(Boolean) : [],
        email: emailFromIdToken(body.id_token),
      }
    },

    async refresh(refreshToken) {
      const body = await token({ grant_type: 'refresh_token', refresh_token: refreshToken })
      if (typeof body.access_token !== 'string') throw new ProviderError('retry', 'token_malformed')
      return { accessToken: body.access_token }
    },

    async revoke(tokenValue) {
      const res = await send(GOOGLE_REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokenValue }),
      })
      if (!res.ok) throw await tokenError(res)
    },

    async checkCalendar(accessToken, calendarId) {
      await ok(await api(accessToken, 'GET', calendarPath(calendarId)))
    },

    async createCalendar(accessToken, { name, timeZone }) {
      const zone = ianaZone(timeZone)
      const res = await ok(
        await api(accessToken, 'POST', '/calendars', {
          summary: name,
          ...(zone ? { timeZone: zone } : {}),
        }),
      )
      const id = (await readJson(res)).id
      if (typeof id !== 'string') throw new ProviderError('retry', 'calendar_malformed')
      return id
    },

    async deleteCalendar(accessToken, calendarId) {
      await ok(await api(accessToken, 'DELETE', calendarPath(calendarId)))
    },

    render(entry: CalendarEntry): RemoteEvent {
      const remoteId = googleEventId(entry.id)
      const description = [entry.description, entry.groupLine, entry.url]
        .filter(Boolean)
        .join('\n\n')
      const zone = ianaZone(entry.timezone)
      const at = (dateTime: string) => ({ dateTime, ...(zone ? { timeZone: zone } : {}) })
      return {
        remoteId,
        body: {
          id: remoteId,
          summary: entry.title,
          description,
          // Update replaces the whole event, so a location that was removed is left out.
          ...(entry.location ? { location: entry.location } : {}),
          start: at(entry.start),
          end: at(entry.end),
          status: entry.status,
          source: { title: 'Potluck', url: entry.url },
          extendedProperties: { private: { potluck_event_id: entry.id } },
        },
      }
    },

    // The id is ours, so a put converges whatever the last run did: an insert that finds the id
    // taken (409, also for an event the user deleted, which Google keeps as cancelled) updates
    // it, and an update that finds nothing (404 or 410) inserts it.
    async putEvent(accessToken, calendarId, { remoteId, body }, known) {
      const events = `${calendarPath(calendarId)}/events`
      const insert = () => api(accessToken, 'POST', events, body)
      const update = () => api(accessToken, 'PUT', `${events}/${remoteId}`, body)
      if (known) {
        const res = await update()
        await ok(res.status === 404 || res.status === 410 ? await insert() : res)
      } else {
        const res = await insert()
        await ok(res.status === 409 ? await update() : res)
      }
    },

    async deleteEvent(accessToken, calendarId, remoteId) {
      await ok(await api(accessToken, 'DELETE', `${calendarPath(calendarId)}/events/${remoteId}`))
    },
  }
}
