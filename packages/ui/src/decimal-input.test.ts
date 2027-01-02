import { describe, expect, it } from 'vitest'
import { parseDecimalInput, readDecimalInput } from './decimal-input'

const LANGUAGES = ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'pt-BR'] as const

/** What a field holds after the text went in: one key at a time on what was there, or at once. */
function typed(text: string, digits: number, locale: string) {
  let field = readDecimalInput('', digits, locale)!
  for (const key of text) field = readDecimalInput(field.text + key, digits, locale) ?? field
  return field
}

/**
 * Worked out by hand from the rules, not from the code. Every language writes one of the two
 * marks as its decimal: English the point, the others the comma. English groups with a comma,
 * German, Spanish and Brazilian Portuguese with a point, French with a space.
 * `no` is no amount, with a reason. Amounts are in minor units.
 */
const no = null
type Row = [
  text: string,
  en: number | null,
  es: number | null,
  fr: number | null,
  de: number | null,
  pt: number | null,
]

const TABLES: Record<number, Row[]> = {
  // Yen, won, dong: a mark before three digits can only group, and there are no decimals.
  0: [
    ['1500', 1500, 1500, 1500, 1500, 1500],
    ['1,500', 1500, 1500, 1500, 1500, 1500],
    ['1.500', 1500, 1500, 1500, 1500, 1500],
    ['15,000', 15000, 15000, 15000, 15000, 15000],
    ['15.000', 15000, 15000, 15000, 15000, 15000],
    ['1,500,000', 1500000, 1500000, 1500000, 1500000, 1500000],
    ['1.500.000', 1500000, 1500000, 1500000, 1500000, 1500000],
    ['12,50', no, no, no, no, no],
    ['12.50', no, no, no, no, no],
    ['1,234.50', no, no, no, no, no],
    ['1.234,50', no, no, no, no, no],
    ['1,5000', no, no, no, no, no],
    ['1500.5', no, no, no, no, no],
  ],
  // Dollars, euros, reais: the language's own grouping mark groups, and only before three digits.
  2: [
    ['1500', 150000, 150000, 150000, 150000, 150000],
    ['1,500', 150000, no, no, no, no],
    ['1.500', no, 150000, no, 150000, 150000],
    ['12,50', 1250, 1250, 1250, 1250, 1250],
    ['12.50', 1250, 1250, 1250, 1250, 1250],
    ['12,5', 1250, 1250, 1250, 1250, 1250],
    ['1,234.50', 123450, 123450, 123450, 123450, 123450],
    ['1.234,50', 123450, 123450, 123450, 123450, 123450],
    ['1,234,567', 123456700, 123456700, 123456700, 123456700, 123456700],
    ['1.234.567', 123456700, 123456700, 123456700, 123456700, 123456700],
    ['1,234,567.89', 123456789, 123456789, 123456789, 123456789, 123456789],
    ['12,34,567', 123456700, 123456700, 123456700, 123456700, 123456700],
    ['0.125', no, no, no, no, no],
    ['12.3456', no, no, no, no, no],
    ['1234,567', no, no, no, no, no],
    ['12.3.4', no, no, no, no, no],
  ],
  // Kuwaiti and Tunisian dinars: three decimals, so a lone mark is always the decimal mark.
  3: [
    ['1500', 1500000, 1500000, 1500000, 1500000, 1500000],
    ['1,500', 1500, 1500, 1500, 1500, 1500],
    ['1.500', 1500, 1500, 1500, 1500, 1500],
    ['12,50', 12500, 12500, 12500, 12500, 12500],
    ['12.50', 12500, 12500, 12500, 12500, 12500],
    ['0.125', 125, 125, 125, 125, 125],
    ['1,234.50', 1234500, 1234500, 1234500, 1234500, 1234500],
    ['1.234,50', 1234500, 1234500, 1234500, 1234500, 1234500],
    ['1,234.567', 1234567, 1234567, 1234567, 1234567, 1234567],
    ['1.234.567', 1234567000, 1234567000, 1234567000, 1234567000, 1234567000],
    ['1.2345', no, no, no, no, no],
  ],
}

const cases = Object.entries(TABLES).flatMap(([digits, rows]) =>
  rows.flatMap(([text, ...amounts]) =>
    LANGUAGES.map((locale, i) => ({ text, digits: Number(digits), locale, units: amounts[i]! })),
  ),
)

describe('amounts in every language', () => {
  it.each(cases)(
    '$text with $digits decimals in $locale is $units',
    ({ text, digits, locale, units }) => {
      const pasted = readDecimalInput(text, digits, locale)!
      expect(pasted).toMatchObject({ text, units })
      expect(typed(text, digits, locale)).toEqual(pasted)
      // No amount always comes with a reason, and an amount never does.
      expect(!!pasted.problem).toBe(units === null)
    },
  )

  it('never passes an amount on the way that is bigger than what it ends on', () => {
    for (const { text, digits, locale, units } of cases) {
      if (units === null) continue
      for (let i = 1; i <= text.length; i++) {
        const soFar = typed(text.slice(0, i), digits, locale).units
        if (soFar !== null) expect(soFar).toBeLessThanOrEqual(units)
      }
    }
  })
})

describe('what stands around a number', () => {
  it.each([
    ['\u00a51,500', 0, 1500],
    ['JPY 1.500', 0, 1500],
    ['1 500 kr', 2, 150000],
    ['1\u202f234,50 \u20ac', 2, 123450],
    ['R$ 1.234,50', 2, 123450],
    ['CA$12.50', 2, 1250],
    ["CHF 1'234.50", 2, 123450],
    ['Rs.500', 2, 50000],
    ['$.99', 2, 99],
    ['12.50 kr.', 2, 1250],
  ])('reads %s', (text, digits, units) => {
    for (const locale of LANGUAGES) expect(parseDecimalInput(text, digits, locale)).toBe(units)
  })

  it.each(['12-15', '3 for 20', '12 50', 'free', '5 x 4'])('does not take %s', (text) => {
    expect(readDecimalInput(text, 2, 'en-US')).toBeNull()
  })
})

describe('percents', () => {
  it('are never in the thousands', () => {
    const percent = (text: string) => readDecimalInput(text, 2, 'en-US', { grouping: false })
    expect(percent('12,5')!.units).toBe(1250)
    expect(percent('33,333')!.problem).toBe('decimals')
    expect(percent('1,234.5')!.problem).toBe('unclear')
  })
})
