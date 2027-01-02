import { describe, expect, it } from 'vitest'
import { cleanGuestName, firstName, shortName } from '../index'

// Same cases as private.clean_guest_name in supabase/tests/22_guest_links.test.sql.
describe('cleanGuestName', () => {
  it('drops invisible characters and collapses whitespace', () => {
    expect(cleanGuestName('  An\u200Ba\u2069\u00A0\tB\nc\u00AD  ')).toBe('Ana B c')
    expect(cleanGuestName('  An\u200Ba\u2069 ')).toBe('Ana')
  })

  it('leaves nothing of a name made only of invisible characters', () => {
    expect(cleanGuestName('\u200B\u200D\uFEFF \u2066\u3164')).toBe('')
    expect(cleanGuestName('\u{E0041}\u{E0042}\uFE0F')).toBe('')
  })

  it('keeps letters, accents and emoji', () => {
    expect(cleanGuestName('Zo\u00EB \u{1F96F}')).toBe('Zo\u00EB \u{1F96F}')
  })
})

describe('firstName', () => {
  it('takes the first word of a display name', () => {
    expect(firstName('Ava Chen')).toBe('Ava')
    expect(firstName('  Ben   Ortiz ')).toBe('Ben')
    expect(firstName('Cleo')).toBe('Cleo')
    expect(firstName('')).toBe('')
  })
})

describe('shortName', () => {
  const label = (names: string[]) => {
    const people = names.map((name, i) => ({ id: `p${i}`, name }))
    return people.map((p) => shortName(p, people))
  }

  it('is the first name when nobody else has it', () => {
    expect(label(['Ava Chen', 'Ben Ortiz', 'Cleo'])).toEqual(['Ava', 'Ben', 'Cleo'])
  })

  it('adds the initial of the last name for people who share a first name', () => {
    expect(label(['Uncle Bob', 'uncle  Jim', 'Ava Chen'])).toEqual(['Uncle B.', 'uncle J.', 'Ava'])
    expect(label(['Sam', 'Sam Lee'])).toEqual(['Sam', 'Sam L.'])
  })

  it('gives the whole name when the initial is the same too', () => {
    expect(label(['Sam Lee', 'Sam Lopez', 'Sam Reyes'])).toEqual(['Sam Lee', 'Sam Lopez', 'Sam R.'])
  })
})
