/**
 * Typed decimal text <-> integer units (cents, basis points). Every money and percent field goes
 * through these so "12,50" reads the same everywhere.
 *
 * People type the mark they are used to, not the one the app's language uses, so a comma and a
 * point are both understood:
 * - both in one number: the last one is the decimal mark, the other groups thousands;
 * - the language's grouping mark before exactly three digits groups ("1,234" in English);
 * - any other single mark is the decimal mark ("12,50" is twelve fifty in every language).
 * Text that could be two different numbers ("1.234" dollars in English) is not read at all.
 */

interface DecimalOptions {
  /** False for numbers that are never in the thousands (percent): a mark is always the decimal. */
  grouping?: boolean
}

interface Reading {
  whole: string
  fraction: string
  /** What the field shows: grouping stays only while more digits could still change its meaning. */
  text: string
}

const GROUP_START = /^[1-9]\d{0,2}$/

const marks = new Map<string | undefined, { decimal: string; group: string | undefined }>()

function separators(locale?: string): { decimal: string; group: string | undefined } {
  let found = marks.get(locale)
  if (!found) {
    // In the millions: Spanish and European Portuguese leave four digit numbers ungrouped.
    const parts = new Intl.NumberFormat(locale).formatToParts(1234567.5)
    found = {
      decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
      group: parts.find((p) => p.type === 'group')?.value,
    }
    marks.set(locale, found)
  }
  return found
}

/** What the text says, or null when it is not one clear number. */
function read(
  raw: string,
  digits: number,
  locale: string | undefined,
  { grouping = true }: DecimalOptions,
): Reading | null {
  const { decimal, group } = separators(locale)
  const typed = raw.replace(/[^\d.,]/g, '')
  const plain = (whole: string, fraction?: string): Reading => {
    const lead = (whole || (fraction === undefined ? '' : '0')).replace(/^0+(?=\d)/, '')
    const kept = (fraction ?? '').slice(0, digits)
    const text = fraction === undefined ? lead : lead + decimal + kept
    return { whole: lead, fraction: kept, text }
  }

  const mark = /[.,](?=\d*$)/.exec(typed)?.[0]
  if (!mark) return plain(typed)
  const groups = typed.split(mark)
  const tail = groups.pop() ?? ''
  const lead = groups[0] ?? ''

  if (/[.,]/.test(groups.join(''))) {
    const grouped = groups.length === 1 && /^[1-9]\d{0,2}([.,]\d{3})+$/.test(lead)
    return grouped ? plain(lead.replace(/[.,]/g, ''), tail) : null
  }

  const groupingMark = grouping && mark === group
  const startsGroups = GROUP_START.test(lead) && groups.slice(1).every((g) => g.length === 3)
  // Still open: "1,2" may become "1,234", so the text stays as typed until the field is left.
  const open = (reading: Reading) => ({ ...reading, text: typed })

  if (groups.length > 1) {
    if (!grouping || !startsGroups) return null
    const whole = groups.join('')
    if (tail.length === 3) return groupingMark ? open(plain(whole + tail)) : plain(whole + tail)
    return groupingMark && tail.length < 3 ? open(plain(whole, tail)) : null
  }
  if (groupingMark && startsGroups) {
    if (tail.length > 3) return null
    return open(tail.length === 3 ? plain(lead + tail) : plain(lead, tail))
  }
  const couldGroup = startsGroups || (groupingMark && /^[1-9]/.test(lead))
  if (grouping && couldGroup && tail.length === 3 && digits < 3) return null
  return plain(lead, tail)
}

/**
 * Parses typed text into an integer count of `10^-digits` units (cents for 2 digits). Drops
 * decimals past `digits`. Returns null for empty input and for text that is not one clear number.
 */
export function parseDecimalInput(
  text: string,
  digits: number,
  locale?: string,
  options: DecimalOptions = {},
): number | null {
  if (!/\d/.test(text)) return null
  const reading = read(text, digits, locale, options)
  if (!reading) return null
  return (
    Number(reading.whole || '0') * 10 ** digits +
    Number(reading.fraction.padEnd(digits, '0') || '0')
  )
}

/** Editable text for `units` (no grouping, locale decimal mark, no trailing ".00"). */
export function formatDecimalInput(units: number | null, digits: number, locale?: string): string {
  if (units === null) return ''
  const scale = 10 ** digits
  const whole = Math.floor(units / scale)
  const frac = units % scale
  if (digits === 0 || frac === 0) return String(whole)
  return `${whole}${separators(locale).decimal}${String(frac).padStart(digits, '0')}`
}

/**
 * The text a field keeps after an edit: digits and marks that read as one number, with at most
 * `digits` decimals. An edit that could mean two numbers is refused, leaving `previous`.
 */
export function sanitizeDecimalInput(
  raw: string,
  digits: number,
  locale?: string,
  previous = '',
  options: DecimalOptions = {},
): string {
  return read(raw, digits, locale, options)?.text ?? previous
}
