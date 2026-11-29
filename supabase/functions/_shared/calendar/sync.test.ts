// Run with `pnpm test:functions`. The engine against a fake Google built from Google's documented
// contracts (fake-google.ts) and an in-memory database.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CandidateRow } from './entries.ts'
import { FAKE_CLIENT, FakeGoogle } from './fake-google.ts'
import { GOOGLE_CALENDAR_SCOPE, googleProvider } from './google.ts'
import {
  acceptGrant,
  planChanges,
  removeRemote,
  syncConnection,
  type ClaimedConnection,
  type Outcome,
  type SyncItem,
  type SyncStore,
} from './sync.ts'

const APP = 'https://potluck.test'
const PLAN_A = '0b6f7a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
const PLAN_B = '1c7a8b5f-2d3e-4f60-9bac-1d2e3f4a5b6c'

function row(id: string, over: Partial<CandidateRow> = {}): CandidateRow {
  return {
    id,
    title: 'Tacos',
    description: null,
    location: 'Park',
    starts_at: '2026-12-05T18:00:00+00:00',
    ends_at: '2026-12-05T20:00:00+00:00',
    duration_minutes: 120,
    timezone: 'Europe/Berlin',
    status: 'scheduled',
    updated_at: '2026-11-29T10:00:00+00:00',
    group_name: 'Taco club',
    rsvp: 'going',
    ...over,
  }
}

/** The database side, as the RPCs and tables behave. */
class MemoryStore implements SyncStore {
  rows: CandidateRow[] = []
  pushed = new Map<string, SyncItem>()
  refresh: string | null
  calendarId: string | null = null
  finished: {
    version: number
    calendarId: string | null
    outcome: Outcome
    errorCode: string | null
  }[] = []
  /** Makes the next saveItem throw, as if the run died between the remote write and the record. */
  crashOnSave = false
  /** Drops the next finish, as if the function instance died before reporting. */
  loseFinish = false

  constructor(refresh: string | null) {
    this.refresh = refresh
  }

  async candidates() {
    return this.rows
  }
  async items() {
    return [...this.pushed.values()]
  }
  async saveItem(_c: string, item: SyncItem) {
    if (this.crashOnSave) {
      this.crashOnSave = false
      throw new Error('connection lost')
    }
    this.pushed.set(item.event_id, item)
  }
  async deleteItem(_c: string, eventId: string) {
    this.pushed.delete(eventId)
  }
  async clearItems() {
    this.pushed.clear()
  }
  async saveCalendar(_c: string, calendarId: string) {
    this.calendarId = calendarId
  }
  async refreshToken() {
    return this.refresh
  }
  async saveRefreshToken(_c: string, token: string) {
    this.refresh = token
  }
  async finish(
    _c: string,
    version: number,
    calendarId: string | null,
    outcome: Outcome,
    errorCode: string | null,
  ) {
    if (this.loseFinish) {
      this.loseFinish = false
      return
    }
    this.finished.push({ version, calendarId, outcome, errorCode })
    if (outcome !== 'reconnect') this.calendarId = calendarId ?? this.calendarId
  }
}

function setup(rows: CandidateRow[] = [row(PLAN_A)]) {
  const google = new FakeGoogle()
  const store = new MemoryStore(google.grant())
  store.rows = rows
  const provider = googleProvider({ ...FAKE_CLIENT, fetch: google.fetch })
  let version = 1
  const sync = () => {
    const connection: ClaimedConnection = {
      id: 'conn-1',
      user_id: 'user-1',
      provider: 'google',
      calendar_id: store.calendarId,
      created_at: '2026-11-29T09:00:00+00:00',
      sync_version: version++,
      timezone: 'America/New_York',
    }
    return syncConnection({ connection, store, provider, appUrl: APP })
  }
  const events = () => google.liveEvents(store.calendarId!)
  return { google, store, provider, sync, events }
}

test('the first sync creates a Potluck calendar and puts every plan in it', async () => {
  const { google, store, sync, events } = setup([row(PLAN_A), row(PLAN_B, { title: 'Hike' })])
  const result = await sync()

  assert.equal(result.outcome, 'ok')
  const calendar = google.calendars.get(store.calendarId!)
  assert.deepEqual([calendar?.summary, calendar?.timeZone], ['Potluck', 'America/New_York'])
  assert.deepEqual(
    events().map((e) => [e.id, e.summary]),
    [
      ['0b6f7a4e1c2d4e5f8a9b0c1d2e3f4a5b', 'Tacos'],
      ['1c7a8b5f2d3e4f609bac1d2e3f4a5b6c', 'Hike'],
    ],
  )
  const tacos = events()[0]!
  assert.deepEqual(tacos.start, { dateTime: '2026-12-05T18:00:00.000Z', timeZone: 'Europe/Berlin' })
  assert.deepEqual(tacos.end, { dateTime: '2026-12-05T20:00:00.000Z', timeZone: 'Europe/Berlin' })
  assert.equal(tacos.location, 'Park')
  assert.equal(tacos.status, 'confirmed')
  assert.match(String(tacos.description), /Group: Taco club/)
  assert.deepEqual(tacos.source, { title: 'Potluck', url: `${APP}/plans/${PLAN_A}` })
  assert.deepEqual(store.finished, [
    { version: 1, calendarId: store.calendarId, outcome: 'ok', errorCode: null },
  ])
})

test('a second sync with nothing changed writes no events', async () => {
  const { google, sync } = setup()
  await sync()
  const before = google.eventWrites().length
  assert.equal((await sync()).outcome, 'ok')
  assert.equal(google.eventWrites().length, before)
})

test('a title change is one update', async () => {
  const { google, store, sync, events } = setup([row(PLAN_A), row(PLAN_B)])
  await sync()
  const before = google.eventWrites().length
  store.rows = [row(PLAN_A, { title: 'Big tacos' }), row(PLAN_B)]
  await sync()
  assert.deepEqual(google.eventWrites().slice(before), [
    `PUT /calendar/v3/calendars/${encodeURIComponent(store.calendarId!)}/events/0b6f7a4e1c2d4e5f8a9b0c1d2e3f4a5b`,
  ])
  assert.deepEqual(
    events().map((e) => e.summary),
    ['Big tacos', 'Tacos'],
  )
})

test('a maybe is tentative in Google', async () => {
  const { sync, events } = setup([row(PLAN_A, { rsvp: 'maybe' })])
  await sync()
  assert.equal(events()[0]?.status, 'tentative')
})

for (const [why, change] of [
  ['declining', (r: CandidateRow[]) => [row(PLAN_A, { rsvp: 'declined' }), r[1]!]],
  ['calling the plan off', (r: CandidateRow[]) => [row(PLAN_A, { status: 'cancelled' }), r[1]!]],
  ['leaving the group', (r: CandidateRow[]) => [r[1]!]],
] as const) {
  test(`${why} removes the plan from Google`, async () => {
    const { store, sync, events } = setup([row(PLAN_A), row(PLAN_B, { title: 'Hike' })])
    await sync()
    store.rows = change(store.rows)
    assert.equal((await sync()).outcome, 'ok')
    assert.deepEqual(
      events().map((e) => e.summary),
      ['Hike'],
    )
    assert.deepEqual([...store.pushed.keys()], [PLAN_B])
  })
}

test('a plan coming back after being removed is restored', async () => {
  const { store, sync, events } = setup()
  await sync()
  store.rows = []
  await sync()
  store.rows = [row(PLAN_A)]
  assert.equal((await sync()).outcome, 'ok')
  assert.deepEqual(
    events().map((e) => e.summary),
    ['Tacos'],
  )
})

test('a run that died after the insert and before recording it does not duplicate on rerun', async () => {
  const { google, store, sync, events } = setup()
  store.crashOnSave = true
  assert.equal((await sync()).outcome, 'retry')
  assert.equal(events().length, 1)
  assert.equal(store.pushed.size, 0)

  assert.equal((await sync()).outcome, 'ok')
  assert.equal(events().length, 1)
  assert.equal(google.calendars.size, 1)
  assert.equal(store.pushed.size, 1)
})

test('a run that died right after making the calendar does not make a second one', async () => {
  const { google, store, sync, events } = setup()
  store.crashOnSave = true
  store.loseFinish = true
  await sync()
  assert.equal((await sync()).outcome, 'ok')
  assert.equal(google.calendars.size, 1)
  assert.equal(events().length, 1)
})

test('a calendar the user deleted in Google is made again and refilled', async () => {
  const { google, store, sync, events } = setup([row(PLAN_A), row(PLAN_B)])
  await sync()
  const first = store.calendarId!
  google.userDeletesCalendar(first)

  assert.equal((await sync()).outcome, 'ok')
  assert.notEqual(store.calendarId, first)
  assert.equal(google.calendars.size, 1)
  assert.equal(events().length, 2)
})

test('an event the user deleted in Google comes back when the plan changes', async () => {
  const { google, store, sync, events } = setup()
  await sync()
  await google.fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(store.calendarId!)}/events/0b6f7a4e1c2d4e5f8a9b0c1d2e3f4a5b`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${[...google.accessTokens.keys()][0]}` },
    },
  )
  assert.equal(events().length, 0)
  store.rows = [row(PLAN_A, { title: 'Moved tacos' })]
  assert.equal((await sync()).outcome, 'ok')
  assert.deepEqual(
    events().map((e) => e.summary),
    ['Moved tacos'],
  )
})

test('a refused refresh token asks the user to reconnect', async () => {
  const { google, store, sync } = setup()
  await sync()
  google.userRevokesAccess()
  const result = await sync()
  assert.deepEqual([result.outcome, result.errorCode], ['reconnect', 'invalid_grant'])
  assert.equal(store.finished.at(-1)?.outcome, 'reconnect')
})

test('a 403 that is not a rate limit asks the user to reconnect', async () => {
  const { google, sync } = setup()
  await sync()
  google.failAfter(0, google.forbidden403())
  assert.equal((await sync()).outcome, 'reconnect')
})

test('rate limits and outages retry later and keep what was pushed', async () => {
  for (const failure of ['rateLimited429', 'rateLimited403', 'outage'] as const) {
    const { google, store, sync } = setup([row(PLAN_A), row(PLAN_B)])
    await sync()
    const hashes = () => [PLAN_A, PLAN_B].map((id) => store.pushed.get(id)?.content_hash)
    const [a, b] = hashes()
    store.rows = [row(PLAN_A, { title: 'x' }), row(PLAN_B, { title: 'y' })]
    // The calendar check and the first update go through; the second update fails.
    google.failAfter(
      2,
      failure === 'outage' ? new Response('{}', { status: 503 }) : google[failure](),
    )

    const result = await sync()
    assert.equal(result.outcome, 'retry', failure)
    assert.equal(result.calendarId, store.calendarId)
    assert.match(String(result.errorCode), failure === 'outage' ? /http_503/ : /rate_limited/)
    const [a2, b2] = hashes()
    assert.notEqual(a2, a, 'the plan pushed before the failure is recorded')
    assert.equal(b2, b, 'the plan that failed is not')

    assert.equal((await sync()).outcome, 'ok', failure)
    assert.deepEqual(
      google.liveEvents(store.calendarId!).map((e) => e.summary),
      ['x', 'y'],
    )
  }
})

test('disconnecting deletes the Potluck calendar and revokes the token', async () => {
  const { google, store, provider, sync } = setup()
  await sync()
  const token = store.refresh!
  await removeRemote(provider, token, store.calendarId)
  assert.equal(google.calendars.size, 0)
  assert.equal(google.refreshTokens.has(token), false)
})

test('disconnecting still revokes when the calendar is already gone', async () => {
  const { google, store, provider, sync } = setup()
  await sync()
  google.userDeletesCalendar(store.calendarId!)
  await removeRemote(provider, store.refresh, store.calendarId)
  assert.equal(google.refreshTokens.size, 0)
})

test('a connect without the calendar scope is refused and revoked', async () => {
  const google = new FakeGoogle()
  const provider = googleProvider({ ...FAKE_CLIENT, fetch: google.fetch })
  const redirectUri = `${APP}/me/calendar`

  const code = await google.issueCode({
    codeVerifier: 'v'.repeat(43),
    redirectUri,
    scopes: ['openid', 'email'],
    email: 'ann@gmail.test',
  })
  const grant = await provider.exchangeCode({ code, codeVerifier: 'v'.repeat(43), redirectUri })
  assert.deepEqual(await acceptGrant(provider, grant), {
    ok: false,
    error: 'calendar_scope_missing',
  })
  assert.equal(google.refreshTokens.size, 0)

  const good = await google.issueCode({
    codeVerifier: 'w'.repeat(43),
    redirectUri,
    scopes: ['openid', 'email', GOOGLE_CALENDAR_SCOPE],
    email: 'ann@gmail.test',
  })
  const accepted = await acceptGrant(
    provider,
    await provider.exchangeCode({ code: good, codeVerifier: 'w'.repeat(43), redirectUri }),
  )
  assert.equal(accepted.ok && accepted.email, 'ann@gmail.test')
  assert.equal(google.refreshTokens.size, 1)
})

test('planChanges puts new and changed plans and deletes plans no longer wanted', () => {
  const d = (eventId: string, hash: string) => ({ eventId, remoteId: eventId, hash, body: {} })
  const item = (event_id: string, content_hash: string) => ({
    event_id,
    remote_id: event_id,
    content_hash,
  })
  const changes = planChanges(
    [d('a', '1'), d('b', '2'), d('c', '3')],
    [item('a', '1'), item('b', 'old'), item('z', '9')],
  )
  assert.deepEqual(
    changes.map((c) =>
      c.kind === 'put' ? `put ${c.desired.eventId} ${c.known}` : `delete ${c.eventId}`,
    ),
    ['put b true', 'put c false', 'delete z'],
  )
})
