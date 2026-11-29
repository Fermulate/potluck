// In-memory Google (OAuth token, revoke, Calendar v3) behind an injectable fetch, for tests.
// Its behavior follows Google's documented contracts, not our adapter:
//   OAuth web server and native app guides: token grants, PKCE S256, invalid_grant, revoke 200/400
//   Calendar v3 reference: calendars insert/get/delete, events insert/update/delete, event id
//     rules (base32hex, 5 to 1024), update replaces the whole event, every timeZone field is
//     an IANA Time Zone Database name and optional on a calendar and on a single event
//   Calendar error guide: 401 authError, 403 insufficientPermissions / rateLimitExceeded,
//     404 notFound, 409 duplicate, 410 deleted, 429 rateLimitExceeded
// A deleted event is kept as status "cancelled" (so inserting its id again is a 409 and an update
// brings it back), as the events resource documents.

export const FAKE_CLIENT = { clientId: 'client-1', clientSecret: 'secret-1' }
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created'

interface FakeEvent {
  body: Record<string, unknown>
  status: string
}

interface FakeCalendar {
  summary: string
  timeZone: string | undefined
  events: Map<string, FakeEvent>
}

interface PendingCode {
  challenge: string
  redirectUri: string
  scopes: string[]
  email: string
}

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { 'Content-Type': 'application/json' },
  })

const apiError = (code: number, reason: string, domain = 'global') =>
  json(code, { error: { code, message: reason, errors: [{ domain, reason, message: reason }] } })

const IANA_ZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])
const zoneOk = (zone: unknown) =>
  zone === undefined || (typeof zone === 'string' && IANA_ZONES.has(zone))
const timesOk = (body: Record<string, unknown>) =>
  [body.start, body.end].every(
    (time) => !!time && zoneOk((time as { timeZone?: unknown }).timeZone),
  )

async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  )
  let binary = ''
  for (const b of digest) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function idToken(email: string): string {
  const part = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${part({ alg: 'RS256' })}.${part({ email, email_verified: true })}.sig`
}

export class FakeGoogle {
  readonly calendars = new Map<string, FakeCalendar>()
  /** refresh token -> scopes it carries */
  readonly refreshTokens = new Map<string, string[]>()
  /** access token -> refresh token it came from */
  readonly accessTokens = new Map<string, string>()
  readonly codes = new Map<string, PendingCode>()
  /** Every request, as "METHOD path". */
  readonly log: string[] = []
  private failures: Response[] = []
  private passes = 0
  private counter = 0

  /** A user who signed in and consented: returns a refresh token. */
  grant(scopes: string[] = ['openid', 'email', CALENDAR_SCOPE]): string {
    const token = `rt-${++this.counter}`
    this.refreshTokens.set(token, scopes)
    return token
  }

  /** Google redirected back with this code after the user consented to `scopes`. */
  async issueCode(input: {
    codeVerifier: string
    redirectUri: string
    scopes: string[]
    email: string
  }): Promise<string> {
    const code = `code-${++this.counter}`
    this.codes.set(code, {
      challenge: await s256(input.codeVerifier),
      redirectUri: input.redirectUri,
      scopes: input.scopes,
      email: input.email,
    })
    return code
  }

  /** After `passes` more API calls go through, the next ones answer these (rate limits, outages). */
  failAfter(passes: number, ...responses: Response[]) {
    this.passes = passes
    this.failures.push(...responses)
  }

  rateLimited429 = () => apiError(429, 'rateLimitExceeded', 'usageLimits')
  rateLimited403 = () => apiError(403, 'rateLimitExceeded', 'usageLimits')
  forbidden403 = () => apiError(403, 'insufficientPermissions')

  /** Events in a calendar that are not deleted. */
  liveEvents(calendarId: string): Record<string, unknown>[] {
    const calendar = this.calendars.get(calendarId)
    if (!calendar) return []
    return [...calendar.events.values()].filter((e) => e.status !== 'cancelled').map((e) => e.body)
  }

  eventWrites(): string[] {
    return this.log.filter((line) =>
      /^(POST|PUT|DELETE) \/calendar\/v3\/calendars\/[^/]+\/events/.test(line),
    )
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )
    const method = init?.method ?? 'GET'
    this.log.push(`${method} ${url.pathname}`)
    const text = typeof init?.body === 'string' ? init.body : init?.body ? String(init.body) : ''

    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') {
      return this.token(new URLSearchParams(text))
    }
    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/revoke') {
      return this.revoke(new URLSearchParams(text).get('token') ?? '')
    }
    if (url.origin === 'https://www.googleapis.com' && url.pathname.startsWith('/calendar/v3/')) {
      if (this.passes > 0) this.passes--
      else if (this.failures.length) return this.failures.shift()!
      const headers = new Headers(init?.headers)
      return this.api(method, url.pathname.slice('/calendar/v3'.length), headers, text)
    }
    return json(404, { error: 'unknown endpoint' })
  }

  private async token(form: URLSearchParams): Promise<Response> {
    if (
      form.get('client_id') !== FAKE_CLIENT.clientId ||
      form.get('client_secret') !== FAKE_CLIENT.clientSecret
    ) {
      return json(401, { error: 'invalid_client' })
    }
    if (form.get('grant_type') === 'authorization_code') {
      const pending = this.codes.get(form.get('code') ?? '')
      this.codes.delete(form.get('code') ?? '')
      if (
        !pending ||
        pending.redirectUri !== form.get('redirect_uri') ||
        pending.challenge !== (await s256(form.get('code_verifier') ?? ''))
      ) {
        return json(400, { error: 'invalid_grant', error_description: 'Bad Request' })
      }
      const refresh = this.grant(pending.scopes)
      const access = this.access(refresh)
      return json(200, {
        access_token: access,
        expires_in: 3599,
        refresh_token: refresh,
        scope: pending.scopes.join(' '),
        token_type: 'Bearer',
        ...(pending.scopes.includes('openid') ? { id_token: idToken(pending.email) } : {}),
      })
    }
    if (form.get('grant_type') === 'refresh_token') {
      const refresh = form.get('refresh_token') ?? ''
      const scopes = this.refreshTokens.get(refresh)
      if (!scopes) {
        return json(400, {
          error: 'invalid_grant',
          error_description: 'Token has been expired or revoked.',
        })
      }
      return json(200, {
        access_token: this.access(refresh),
        expires_in: 3599,
        scope: scopes.join(' '),
        token_type: 'Bearer',
      })
    }
    return json(400, { error: 'unsupported_grant_type' })
  }

  private access(refresh: string): string {
    const token = `at-${++this.counter}`
    this.accessTokens.set(token, refresh)
    return token
  }

  private revoke(token: string): Response {
    const refresh = this.refreshTokens.has(token) ? token : this.accessTokens.get(token)
    if (!refresh || !this.refreshTokens.has(refresh)) return json(400, { error: 'invalid_token' })
    this.refreshTokens.delete(refresh)
    for (const [access, from] of this.accessTokens)
      if (from === refresh) this.accessTokens.delete(access)
    return json(200, {})
  }

  private api(method: string, path: string, headers: Headers, text: string): Response {
    const access = headers.get('Authorization')?.replace(/^Bearer /, '') ?? ''
    const refresh = this.accessTokens.get(access)
    if (!refresh) return apiError(401, 'authError')
    if (!this.refreshTokens.get(refresh)?.includes(CALENDAR_SCOPE)) {
      return apiError(403, 'insufficientPermissions')
    }
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    const parts = path.split('/').filter(Boolean).map(decodeURIComponent)

    if (parts[0] !== 'calendars') return apiError(404, 'notFound')
    if (parts.length === 1 && method === 'POST') {
      if (typeof body.summary !== 'string') return apiError(400, 'required')
      if (!zoneOk(body.timeZone)) return apiError(400, 'invalid')
      const id = `c${++this.counter}@group.calendar.google.com`
      this.calendars.set(id, {
        summary: body.summary,
        timeZone: typeof body.timeZone === 'string' ? body.timeZone : undefined,
        events: new Map(),
      })
      return json(200, {
        kind: 'calendar#calendar',
        id,
        summary: body.summary,
        timeZone: body.timeZone,
      })
    }
    const calendarId = parts[1]!
    const calendar = this.calendars.get(calendarId)
    if (!calendar) return apiError(404, 'notFound')

    if (parts.length === 2) {
      if (method === 'GET')
        return json(200, { kind: 'calendar#calendar', id: calendarId, summary: calendar.summary })
      if (method === 'DELETE') {
        this.calendars.delete(calendarId)
        return json(204, null)
      }
    }
    if (parts[2] !== 'events') return apiError(404, 'notFound')
    if (parts.length === 3 && method === 'POST') {
      const id = typeof body.id === 'string' ? body.id : `gen${++this.counter}`
      if (!/^[a-v0-9]{5,1024}$/.test(id)) return apiError(400, 'invalid')
      if (!body.start || !body.end) return apiError(400, 'required')
      if (!timesOk(body)) return apiError(400, 'invalid')
      if (calendar.events.has(id)) return apiError(409, 'duplicate')
      calendar.events.set(id, { body: { ...body, id }, status: String(body.status ?? 'confirmed') })
      return json(200, { ...body, id })
    }
    const eventId = parts[3]!
    const event = calendar.events.get(eventId)
    if (method === 'PUT') {
      if (!event) return apiError(404, 'notFound')
      if (!body.start || !body.end) return apiError(400, 'required')
      if (!timesOk(body)) return apiError(400, 'invalid')
      calendar.events.set(eventId, {
        body: { ...body, id: eventId },
        status: String(body.status ?? 'confirmed'),
      })
      return json(200, { ...body, id: eventId })
    }
    if (method === 'DELETE') {
      if (!event) return apiError(404, 'notFound')
      if (event.status === 'cancelled') return apiError(410, 'deleted')
      event.status = 'cancelled'
      return json(204, null)
    }
    return apiError(404, 'notFound')
  }

  /** The user deletes the Potluck calendar in Google Calendar. */
  userDeletesCalendar(calendarId: string) {
    this.calendars.delete(calendarId)
  }

  /** The user removes Potluck's access in their Google account settings. */
  userRevokesAccess() {
    this.refreshTokens.clear()
    this.accessTokens.clear()
  }
}
