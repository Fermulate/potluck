// Run with `pnpm test:functions` (Node's test runner; the module has no Deno imports).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CalendarEntry } from '../_shared/calendar/entries.ts'
import { escapeText, fold, renderFeed } from './ics.ts'

const octets = (s: string) => new TextEncoder().encode(s).length

test('escapes backslashes, separators and every kind of line break', () => {
  assert.equal(escapeText('a\\b, c; d'), 'a\\\\b\\, c\\; d')
  assert.equal(escapeText('one\ntwo'), 'one\\ntwo')
  assert.equal(escapeText('one\r\ntwo'), 'one\\ntwo')
  assert.equal(escapeText('one\rtwo'), 'one\\ntwo')
  // A bare CR must never reach the feed: it would end the content line.
  assert.ok(!escapeText('a\rb\r\nc').includes('\r'))
})

test('leaves short lines alone', () => {
  assert.equal(fold('SUMMARY:Tacos'), 'SUMMARY:Tacos')
  assert.equal(fold('X'.repeat(75)), 'X'.repeat(75))
})

test('folds long ASCII lines at 75 octets', () => {
  const folded = fold('DESCRIPTION:' + 'a'.repeat(200))
  const lines = folded.split('\r\n')
  assert.ok(lines.length > 2)
  for (const line of lines) assert.ok(octets(line) <= 75, `${octets(line)} octets`)
  assert.equal(folded.replace(/\r\n /g, ''), 'DESCRIPTION:' + 'a'.repeat(200))
})

test('folds multi-byte text by octets without splitting a character', () => {
  // Each of these is 2 to 4 bytes in UTF-8; counting UTF-16 units would overrun 75 octets.
  const text = 'SUMMARY:' + 'Café 🍕 Zürich 東京 '.repeat(20)
  const folded = fold(text)
  const lines = folded.split('\r\n')
  for (const line of lines) {
    assert.ok(octets(line) <= 75, `${octets(line)} octets`)
    assert.ok(!line.includes('�'))
    // No lone surrogate halves at the edges.
    assert.ok(!/^ ?[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(line))
  }
  assert.equal(folded.replace(/\r\n /g, ''), text)
})

const entry = (over: Partial<CalendarEntry> = {}): CalendarEntry => ({
  id: 'p1',
  title: 'Tacos',
  description: null,
  location: null,
  start: '2026-12-05T18:00:00.000Z',
  end: '2026-12-05T20:00:00.000Z',
  timezone: 'Europe/Berlin',
  status: 'confirmed',
  updatedAt: '2026-11-29T10:00:00.000Z',
  groupLine: 'Group: Taco club',
  url: 'https://potluck.test/plans/p1',
  ...over,
})

const feedEvents = (entries: CalendarEntry[]) =>
  renderFeed(entries, new Date('2026-11-29T12:00:00Z'))
    .split('BEGIN:VEVENT\r\n')
    .slice(1)
    .map((block) =>
      Object.fromEntries(
        block
          .split('\r\n')
          .filter((line) => line.includes(':'))
          .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)]),
      ),
    )

test('the feed shows each entry with its status, times, link and group', () => {
  const [confirmed, tentative, cancelled] = feedEvents([
    entry({ id: 'a', location: 'Park' }),
    entry({ id: 'b', status: 'tentative' }),
    entry({ id: 'c', status: 'cancelled', description: 'Rain' }),
  ])
  assert.deepEqual(
    [confirmed?.STATUS, tentative?.STATUS, cancelled?.STATUS],
    ['CONFIRMED', 'TENTATIVE', 'CANCELLED'],
  )
  assert.equal(confirmed?.UID, 'a@potluck')
  assert.equal(confirmed?.DTSTART, '20261205T180000Z')
  assert.equal(confirmed?.DTEND, '20261205T200000Z')
  assert.equal(confirmed?.LOCATION, 'Park')
  assert.equal(confirmed?.URL, 'https://potluck.test/plans/p1')
  assert.equal(confirmed?.DESCRIPTION, 'Group: Taco club')
  assert.equal(cancelled?.DESCRIPTION, 'Rain\\nGroup: Taco club')
})

test('the feed is a calendar even with no plans', () => {
  const text = renderFeed([], new Date('2026-11-29T12:00:00Z'))
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\n'))
  assert.ok(text.endsWith('END:VCALENDAR\r\n'))
  assert.ok(!text.includes('BEGIN:VEVENT'))
})
