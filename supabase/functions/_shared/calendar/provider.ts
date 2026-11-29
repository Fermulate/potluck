// What the calendar adapter does for the engine and the connect flow. Google (google.ts) is the
// only one.
// No Deno APIs, so the tests run under Node too.
import type { CalendarEntry } from './entries.ts'

/**
 * Every provider failure, classified once by the adapter:
 *   auth      the provider refused our refresh token or our access: the user has to connect again
 *   retry     rate limits, server errors, network: the same request may work later
 *   rejected  the provider refused this one request as invalid: other requests may still work
 *   gone      the calendar or event is not there (any more)
 */
export type ErrorKind = 'auth' | 'retry' | 'rejected' | 'gone'

export class ProviderError extends Error {
  readonly kind: ErrorKind
  /** Short code kept in calendar_connections.last_error, e.g. invalid_grant, rate_limited, http_503. */
  readonly code: string

  constructor(kind: ErrorKind, code: string) {
    super(`${kind}: ${code}`)
    this.kind = kind
    this.code = code
  }
}

export interface Grant {
  accessToken: string
  refreshToken: string | null
  /** Scopes the user actually granted (they may untick some). */
  scopes: string[]
  email: string | null
}

export interface RemoteEvent {
  remoteId: string
  /** The exact body sent to the provider; its hash decides whether a put is needed. */
  body: Record<string, unknown>
}

export interface CalendarProvider {
  readonly id: string
  /** The scope without which we cannot keep the calendar. */
  readonly calendarScope: string
  authorizeUrl(input: { redirectUri: string; state: string; codeChallenge: string }): string
  exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }): Promise<Grant>
  /** A fresh access token. */
  refresh(refreshToken: string): Promise<{ accessToken: string }>
  revoke(token: string): Promise<void>
  /** Resolves when the calendar is there; throws gone when it is not. */
  checkCalendar(accessToken: string, calendarId: string): Promise<void>
  createCalendar(accessToken: string, input: { name: string; timeZone: string }): Promise<string>
  deleteCalendar(accessToken: string, calendarId: string): Promise<void>
  render(entry: CalendarEntry): RemoteEvent
  /** Creates or replaces the event under its remote id. known: we pushed it before. */
  putEvent(
    accessToken: string,
    calendarId: string,
    event: RemoteEvent,
    known: boolean,
  ): Promise<void>
  deleteEvent(accessToken: string, calendarId: string, remoteId: string): Promise<void>
}
