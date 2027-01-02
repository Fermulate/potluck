/**
 * Typed decimal text <-> integer units (cents, basis points). Every money and percent field goes
 * through these so an amount reads the same everywhere.
 *
 * People type the marks they are used to, not the ones the app's language uses, so a comma and a
 * point are both understood:
 * - both in one number: the last one is the decimal mark, the other groups thousands;
 * - no decimals in the currency (yen): a mark before exactly three digits groups thousands, in
 *   every language, and nothing else is an amount;
 * - three decimals or more (Kuwaiti dinar): a lone mark is the decimal mark, in every language.
 *   "1.500" is how one and a half dinars is written, and read that way the amount never jumps:
 *   1.5, 1.50 and 1.500 are the same while typing. As thousands it would be 1000 times more than
 *   the field seems to say;
 * - two decimals: the language's own grouping mark before three digits groups ("1,234" in
 *   English), any other mark before one or two digits is the decimal mark ("12,50" everywhere).
 *
 * Nothing is guessed or cut: text that could be two numbers ("1.234" dollars in English) or has
 * more decimals than the currency stays as typed, has no value, and says why.
 */

/** Why typed text is not an amount: more decimals than fit, or not clearly one number. */
export type DecimalProblem = 'decimals' | 'unclear'

export interface DecimalReading {
  /** The number as typed, without a currency or spaces around it. */
  text: string
  /** Integer count of `10^-digits` units; null when empty or not (yet) an amount. */
  units: number | null
  problem?: DecimalProblem
  /** More digits could still make it an amount ("1,5" yen on the way to "1,500"). */
  waiting?: boolean
}

interface DecimalOptions {
  /** False for numbers that are never in the thousands (percent): a mark is always the decimal. */
  grouping?: boolean
}

const GROUP_START = /^[1-9]\d{0,2}$/
/** "1,234,567" and "1.234.567"; Indian English groups as "12,34,567". */
const GROUPED = /^[1-9]\d{0,2}(?:,\d{3})+$|^[1-9]\d{0,2}(?:\.\d{3})+$|^[1-9]\d?(?:,\d{2})+,\d{3}$/
/** The same with the last group still being typed. */
const GROUPING =
  /^[1-9]\d{0,2}(?:,\d{3})*,\d{0,3}$|^[1-9]\d{0,2}(?:\.\d{3})*\.\d{0,3}$|^[1-9]\d?(?:,\d{2})+,\d{0,3}$/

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

/**
 * The number in the text, without what may stand around it ("¥1,500", "Rs. 500", "1 500,00 kr.")
 * and without spaces or apostrophes between thousands. Null when there is anything else in it.
 */
function numberIn(raw: string): string | null {
  const first = raw.search(/\d/)
  if (first < 0) {
    const text = raw.trim()
    return text === '' || text === '.' || text === ',' ? text : null
  }
  const last = raw.search(/\d\D*$/)
  const before = raw.slice(0, first)
  const middle = raw.slice(first, last + 1)
  const after = raw.slice(last + 1)
  // ".99" starts with its mark; the one in "Rs.500" belongs to the currency.
  const leading = /(?:^|[^\p{L}])([.,])$/u.exec(before)?.[1] ?? ''
  const trailing = /^[.,]*/.exec(after)?.[0] ?? ''
  if (/[^\d.,\s'’]/.test(middle)) return null
  if (/[\s'’]/.test(middle) && !/^\d{1,3}(?:[\s'’]\d{3})+(?:[.,]\d*)?$/.test(middle)) return null
  return leading + middle.replace(/[\s'’]/g, '') + trailing
}

/** Reads typed or pasted text. Null when there is no number in it to keep in the field. */
export function readDecimalInput(
  raw: string,
  digits: number,
  locale?: string,
  { grouping = true }: DecimalOptions = {},
): DecimalReading | null {
  const text = numberIn(raw)
  if (text === null) return null
  if (text === '') return { text, units: null }
  if (!/\d/.test(text)) return { text, units: null, problem: 'unclear', waiting: true }

  const amount = (whole: string, fraction = ''): DecimalReading =>
    fraction.length > digits
      ? { text, units: null, problem: 'decimals' }
      : {
          text,
          units:
            Number(whole.replace(/[.,]/g, '') || '0') * 10 ** digits +
            Number(fraction.padEnd(digits, '0') || '0'),
        }
  const unclear: DecimalReading = { text, units: null, problem: 'unclear' }

  const mark = /[.,](?=\d*$)/.exec(text)?.[0]
  if (!mark) return amount(text)
  const parts = text.split(mark)
  const tail = parts.pop() ?? ''
  const lead = parts[0] ?? ''

  if (/[.,]/.test(parts.join(''))) {
    return parts.length === 1 && grouping && GROUPED.test(lead) ? amount(lead, tail) : unclear
  }
  if (parts.length > 1) {
    if (!grouping) return unclear
    if (GROUPED.test(text)) return amount(text)
    return GROUPING.test(text) ? { ...unclear, waiting: true } : unclear
  }
  if (digits === 0 && GROUP_START.test(lead) && tail !== '' && tail.length <= 3) {
    if (tail.length === 3) return amount(text)
    return { text, units: null, problem: 'decimals', waiting: true }
  }
  if (grouping && digits > 0 && digits < 3 && tail.length === 3 && /^[1-9]/.test(lead)) {
    const grouped = mark === separators(locale).group && GROUP_START.test(lead)
    return grouped ? amount(text) : unclear
  }
  return amount(lead, tail)
}

/** The units `readDecimalInput` finds, for text that does not stay in a field. */
export function parseDecimalInput(
  text: string,
  digits: number,
  locale?: string,
  options?: DecimalOptions,
): number | null {
  return readDecimalInput(text, digits, locale, options)?.units ?? null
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
