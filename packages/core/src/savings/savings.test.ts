import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { savingsPercent, savingsSteps, weeklySavings } from './savings'

describe('savingsPercent', () => {
  it('rounds down, so 100 means all of it', () => {
    expect(savingsPercent(0, 25000)).toBe(0)
    expect(savingsPercent(12000, 25000)).toBe(48)
    expect(savingsPercent(24999, 25000)).toBe(99)
    expect(savingsPercent(25000, 25000)).toBe(100)
  })

  it('goes past 100 when someone saves more', () => {
    expect(savingsPercent(30000, 25000)).toBe(120)
  })

  it('counts a share of nothing as done', () => {
    expect(savingsPercent(0, 0)).toBe(100)
  })

  it('reaches 100 exactly when the target is reached', () => {
    const cents = fc.integer({ min: 1, max: 100_000_000_000 })
    fc.assert(
      fc.property(cents, cents, (saved, target) => {
        expect(savingsPercent(saved, target) >= 100).toBe(saved >= target)
      }),
    )
  })
})

describe('savingsSteps', () => {
  it('offers round amounts sized to the share', () => {
    expect(savingsSteps(0, 25000, 'USD')).toEqual([2000, 5000])
    expect(savingsSteps(0, 100000, 'USD')).toEqual([10000, 20000])
    expect(savingsSteps(0, 30000, 'JPY')).toEqual([2000, 5000])
  })

  it('leaves out what would go past the share', () => {
    expect(savingsSteps(21000, 25000, 'USD')).toEqual([2000])
    expect(savingsSteps(25000, 25000, 'USD')).toEqual([])
    expect(savingsSteps(40000, 25000, 'USD')).toEqual([])
  })

  it('never offers less than one whole unit, or the same amount twice', () => {
    expect(savingsSteps(0, 300, 'USD')).toEqual([100])
    expect(savingsSteps(0, 50, 'USD')).toEqual([])
  })
})

describe('weeklySavings', () => {
  it('spreads what is left over the whole weeks that remain, rounded up', () => {
    expect(weeklySavings(25000, '2026-06-01', '2026-08-24', 100)).toBe(2100)
    expect(weeklySavings(100, '2026-06-01', '2026-06-30')).toBe(25)
  })

  it('has nothing to say without a day, without anything left, or in the last two weeks', () => {
    expect(weeklySavings(25000, '2026-06-01', null)).toBeNull()
    expect(weeklySavings(0, '2026-06-01', '2026-08-24')).toBeNull()
    expect(weeklySavings(25000, '2026-06-01', '2026-06-14')).toBeNull()
    expect(weeklySavings(25000, '2026-06-01', '2026-05-01')).toBeNull()
  })

  it('is always enough', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 2, max: 200 }),
        (left, weeks) => {
          const due = new Date(Date.UTC(2026, 0, 1 + weeks * 7)).toISOString().slice(0, 10)
          expect(weeklySavings(left, '2026-01-01', due, 100)! * weeks).toBeGreaterThanOrEqual(left)
        },
      ),
    )
  })
})
