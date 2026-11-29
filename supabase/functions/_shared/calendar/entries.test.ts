// Run with `pnpm test:functions`. The one rule for which plans go in a calendar.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toEntries, type CandidateRow } from './entries.ts'

const row = (over: Partial<CandidateRow> = {}): CandidateRow => ({
  id: 'p1',
  title: 'Tacos',
  description: 'Bring salsa',
  location: 'Park',
  starts_at: '2026-12-05T18:00:00+00:00',
  ends_at: '2026-12-05T20:30:00+00:00',
  duration_minutes: 120,
  timezone: 'Europe/Berlin',
  status: 'scheduled',
  updated_at: '2026-11-29T10:00:00+00:00',
  group_name: 'Taco club',
  rsvp: null,
  ...over,
})

const statuses = (rows: CandidateRow[]) =>
  toEntries(rows, 'https://potluck.test', 'en').map((e) => [e.id, e.status])

test('a declined plan is left out', () => {
  assert.deepEqual(statuses([row({ id: 'a', rsvp: 'declined' }), row({ id: 'b' })]), [
    ['b', 'confirmed'],
  ])
})

test('a maybe is tentative; going, no answer and done plans are confirmed', () => {
  assert.deepEqual(
    statuses([
      row({ id: 'maybe', rsvp: 'maybe' }),
      row({ id: 'going', rsvp: 'going' }),
      row({ id: 'none', rsvp: null }),
      row({ id: 'done', status: 'done' }),
    ]),
    [
      ['maybe', 'tentative'],
      ['going', 'confirmed'],
      ['none', 'confirmed'],
      ['done', 'confirmed'],
    ],
  )
})

test('a called off plan stays, as cancelled, unless the user declined it', () => {
  assert.deepEqual(
    statuses([
      row({ id: 'off', status: 'cancelled', rsvp: 'maybe' }),
      row({ id: 'gone', status: 'cancelled', rsvp: 'declined' }),
    ]),
    [['off', 'cancelled']],
  )
})

test('a plan with no end lasts its duration', () => {
  const [entry] = toEntries(
    [row({ ends_at: null, duration_minutes: 90 })],
    'https://potluck.test',
    'en',
  )
  assert.deepEqual(
    [entry?.start, entry?.end],
    ['2026-12-05T18:00:00.000Z', '2026-12-05T19:30:00.000Z'],
  )
})

test('an entry keeps the plan details and links to the plan', () => {
  const [entry] = toEntries([row()], 'https://potluck.test/', 'en')
  assert.deepEqual(entry, {
    id: 'p1',
    title: 'Tacos',
    description: 'Bring salsa',
    location: 'Park',
    start: '2026-12-05T18:00:00.000Z',
    end: '2026-12-05T20:30:00.000Z',
    timezone: 'Europe/Berlin',
    status: 'confirmed',
    updatedAt: '2026-11-29T10:00:00.000Z',
    groupLine: 'Group: Taco club',
    url: 'https://potluck.test/plans/p1',
  })
})

test('the group line is in the reader language, English when we do not speak it', () => {
  // The word for "group" as packages/i18n has it per language (insights.group).
  const line = (locale: string | null, name = 'Taco club') =>
    toEntries([row({ group_name: name })], 'https://potluck.test', locale)[0]?.groupLine
  assert.deepEqual(
    ['en', 'de', 'es', 'fr', 'pt', 'pt-BR', 'ja', null].map((locale) => line(locale)),
    [
      'Group: Taco club',
      'Gruppe: Taco club',
      'Grupo: Taco club',
      'Groupe : Taco club',
      'Grupo: Taco club',
      'Grupo: Taco club',
      'Group: Taco club',
      'Group: Taco club',
    ],
  )
  assert.equal(line('de', 'Cash $& carry'), 'Gruppe: Cash $& carry')
})
