/**
 * Savings goals (ADR 24): the small sums the screens show. The numbers themselves come from
 * `group_savings_goals`, which leaves out what the viewer may not see; shares use `splitEqual`
 * and `splitExact`, the same rules as `private.compute_splits`.
 *
 * Everything works in whole units: minor units of a currency, or percent points.
 */
import { minorUnits } from '../currency'

/**
 * How far `saved` is towards `target`, in whole percent, rounded down so 100 always means all of
 * it. More than the target reads above 100. Nothing to save counts as done.
 */
export function savingsPercent(saved: number, target: number): number {
  if (target <= 0) return 100
  return Number((BigInt(saved) * 100n) / BigInt(target))
}

const NICE_STEPS = [1, 2, 5]

/** The largest of 1, 2, 5, 10, 20, 50, ... that is not above `value` (at least 1). */
function niceStep(value: number): number {
  let best = 1
  for (let scale = 1; scale <= value; scale *= 10) {
    for (const step of NICE_STEPS) if (step * scale <= value) best = step * scale
  }
  return best
}

/**
 * Two round amounts to add with one tap, sized to the share: about a tenth and a quarter of it
 * ($20 and $50 for a $250 share). Amounts that would go past the share are left out, since
 * "all of it" covers those.
 */
export function savingsSteps(saved: number, share: number, currency: string): number[] {
  const unit = 10 ** minorUnits(currency)
  const whole = share / unit
  const steps = new Set([whole / 10, whole / 4].map((part) => niceStep(part) * unit))
  return [...steps].filter((step) => step < share - saved)
}

const DAY_MS = 86_400_000

/**
 * What to put aside each week to have `left` by `dueOn` (both days `YYYY-MM-DD`), rounded up to
 * a whole `unit` (a dollar, a percent point). Null when there is nothing left to save or under two
 * weeks to do it in: then the amount left says it all.
 */
export function weeklySavings(
  left: number,
  today: string,
  dueOn: string | null,
  unit = 1,
): number | null {
  if (!dueOn || left <= 0) return null
  const days = Math.round(
    (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS,
  )
  const weeks = Math.floor(days / 7)
  if (!(weeks >= 2)) return null
  return Math.ceil(left / weeks / unit) * unit
}
