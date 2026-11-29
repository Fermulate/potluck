// RFC 5545 rendering of the calendar feed. No Deno APIs, so the tests run under Node too.
import type { CalendarEntry } from '../_shared/calendar/entries.ts'

/** Escapes a TEXT value. CRLF and bare CR count as line breaks, like LF. */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/[,;]/g, (c) => `\\${c}`)
}

const encoder = new TextEncoder()
const LIMIT = 75

/**
 * Folds a content line so no physical line is longer than 75 octets of UTF-8, breaking only
 * between characters (a continuation line starts with one space, which counts toward its 75).
 */
export function fold(line: string): string {
  if (encoder.encode(line).length <= LIMIT) return line
  const out: string[] = []
  let current = ''
  let size = 0
  for (const char of line) {
    const bytes = encoder.encode(char).length
    if (size + bytes > LIMIT) {
      out.push(current)
      current = ' '
      size = 1
    }
    current += char
    size += bytes
  }
  out.push(current)
  return out.join('\r\n')
}

function stamp(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
}

/** The whole VCALENDAR for a user's entries (see _shared/calendar/entries.ts for which). */
export function renderFeed(entries: readonly CalendarEntry[], now: Date): string {
  const dtstamp = stamp(now.toISOString())
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Potluck//Plans//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Potluck',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ]
  for (const e of entries) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.id}@potluck`,
      `DTSTAMP:${dtstamp}`,
      `LAST-MODIFIED:${stamp(e.updatedAt)}`,
      `DTSTART:${stamp(e.start)}`,
      `DTEND:${stamp(e.end)}`,
      `SUMMARY:${escapeText(e.title)}`,
      `STATUS:${e.status.toUpperCase()}`,
      `URL:${e.url}`,
    )
    const description = [e.description, `Group: ${e.groupName}`].filter(Boolean).join('\n')
    lines.push(`DESCRIPTION:${escapeText(description)}`)
    if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`)
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}
