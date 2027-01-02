import type { SavingsGoal, SavingsPerson } from '@potluck/api'
import { formatDate, formatMoney, intlLocale, t } from '@potluck/i18n'
import { errorMessage } from '@/lib/errors'
import { joinNames } from '@/features/plans/format'

/** A whole percent in the app's language ("40%", "40 %"). */
export function formatPercent(percent: number): string {
  return new Intl.NumberFormat(intlLocale(), { style: 'percent' }).format(percent / 100)
}

/** One of a goal's numbers as people read it: money, or a percent. */
export function formatSaved(goal: Pick<SavingsGoal, 'currency'>, value: number): string {
  return goal.currency ? formatMoney(value, goal.currency) : formatPercent(value)
}

/** A round amount on a button: "$20", not "$20.00". */
export function formatStep(goal: Pick<SavingsGoal, 'currency'>, value: number): string {
  return goal.currency
    ? formatMoney(value, goal.currency, { trimZeros: true })
    : formatPercent(value)
}

/** The last day a goal may be due, ten years from now, as the database has it. */
export function lastDueDay(today: string): string {
  return `${Number(today.slice(0, 4)) + 10}${today.slice(4)}`
}

/** A goal's day, with the year only when it is not this one. A day no calendar has stays as it is. */
export function formatDay(day: string, today: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) return day
  const style = day.slice(0, 4) === today.slice(0, 4) ? 'dayMonth' : 'dayMonthYear'
  return formatDate(day, { timeZone: 'UTC', style })
}

/** What counts as all of it for one person: their share, or 100 percent. */
export function shareOf(goal: Pick<SavingsGoal, 'tracks'>, person: SavingsPerson): number {
  return goal.tracks === 'amount' ? (person.shareCents ?? 0) : 100
}

/** What counts as all of it for everyone together. */
export function targetOf(goal: Pick<SavingsGoal, 'targetCents'>): number {
  return goal.targetCents ?? 100
}

/** Everyone together is there, as far as the viewer may know. */
export function isReached(goal: Pick<SavingsGoal, 'saved' | 'targetCents'>): boolean {
  return goal.saved !== null && goal.saved >= targetOf(goal)
}

export type NameOf = (id: string, options?: { lower?: boolean }) => string

/** "you, Ava and Ben": organizers by name, the viewer first when they are one. */
export function organizerNames(organizers: string[], viewerId: string, nameOf: NameOf): string {
  const ordered = [...organizers].sort((a, b) => Number(b === viewerId) - Number(a === viewerId))
  return joinNames(
    ordered.map((id) => nameOf(id, { lower: true })),
    5,
  )
}

/** With this few people in, the total says who saved what. */
const FEW = 2

/** Who is going to see a number someone is about to enter. */
export function whoSees(goal: SavingsGoal, viewerId: string, nameOf: NameOf): string {
  if (goal.peopleOpen) return t('savings.sees.everyone')
  const everyone = [viewerId, ...goal.organizers.filter((id) => id !== viewerId)]
  const line =
    everyone.length === 1
      ? t('savings.sees.onlyYou')
      : t('savings.sees.only', { names: organizerNames(everyone, viewerId, nameOf) })
  if (!goal.totalOpen) return line
  const total = goal.people.length <= FEW ? t('savings.sees.givesAway') : t('savings.sees.inTotal')
  return `${line} ${total}`
}

/** Whether a number entered now reaches someone it would not have reached in `told`. */
export function seenByMore(told: SavingsGoal, now: SavingsGoal): boolean {
  if (told.peopleOpen) return false
  return (
    now.peopleOpen ||
    (now.totalOpen && !told.totalOpen) ||
    now.organizers.some((id) => !told.organizers.includes(id))
  )
}

/** Both visibility settings in one line. */
export function visibilityLine({
  peopleOpen,
  totalOpen,
}: Pick<SavingsGoal, 'peopleOpen' | 'totalOpen'>): string {
  if (peopleOpen) {
    return totalOpen ? t('savings.visibility.allOpen') : t('savings.visibility.totalHidden')
  }
  return totalOpen ? t('savings.visibility.peopleHidden') : t('savings.visibility.allHidden')
}

export function savingsErrorMessage(error: unknown): string {
  return errorMessage(error, 'savings.errors')
}

/** Said when someone is all the way there. `name` is for someone else, null for the viewer. */
export function doneLine(goal: Pick<SavingsGoal, 'tracks'>, name: string | null): string {
  if (goal.tracks === 'percent') {
    return name === null
      ? t('savings.yours.donePercent')
      : t('savings.update.donePercentFor', { name })
  }
  return name === null ? t('savings.yours.done') : t('savings.update.doneFor', { name })
}

/** How far someone or everyone is, in words: "$120.00 of $250.00", or "40%". */
export function progressText(
  goal: Pick<SavingsGoal, 'currency'>,
  saved: number,
  target: number,
): string {
  return goal.currency
    ? t('savings.total.amount', {
        saved: formatSaved(goal, saved),
        target: formatSaved(goal, target),
      })
    : formatPercent(saved)
}

/** The heading of a goal's card. */
export const goalHeadingId = (goalId: string) => `savings-goal-${goalId}`
