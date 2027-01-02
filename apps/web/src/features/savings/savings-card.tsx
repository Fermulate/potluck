import { moneyKeys, type SavingsGoal, type SavingsPerson } from '@potluck/api'
import { dayKey, minorUnits, savingsPercent, weeklySavings } from '@potluck/core'
import { t } from '@potluck/i18n'
import { Avatar, Button, Card, Confetti, IconButton, ProgressBar } from '@potluck/ui'
import { useIsFetching } from '@tanstack/react-query'
import { Eye, EyeOff, Pencil, PiggyBank } from 'lucide-react'
import { useState } from 'react'
import { useNameOf, usePeople } from '@/features/expenses/money-data'
import { GoodToKnow } from '@/features/help/help'
import { useNow } from '@/features/plans/use-now'
import { useViewer } from '@/features/plans/viewer'
import { avatarSrc } from '@/lib/queries'
import {
  doneLine,
  formatDay,
  formatPercent,
  formatSaved,
  formatStep,
  goalHeadingId,
  organizerNames,
  shareOf,
  targetOf,
  visibilityLine,
} from './format'
import { GoalSheet } from './goal-sheet'
import { ProgressSheet } from './progress-sheet'

/** Rows shown before "Show more": on the goal's plan, and in a list of goals. */
const FIRST_PEOPLE = 5
const FIRST_IN_LIST = 3

interface SavingsCardProps {
  groupId: string
  goal: SavingsGoal
  /** An archived group is read only. */
  readOnly: boolean
  /** Headline: the goal's own name in a list (which says once that Potluck only keeps track). */
  title?: string
}

/** One goal: how far everyone is, how far you are, and one button to update it. */
export function SavingsCard({ groupId, goal, readOnly, title }: SavingsCardProps) {
  const { userId, timeZone } = useViewer()
  const nameOf = useNameOf(groupId)
  const [updating, setUpdating] = useState<SavingsPerson | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [party, setParty] = useState(0)

  const Heading = title ? 'h4' : 'h2'
  const mine = goal.people.find((p) => p.userId === userId)
  const canEdit = goal.isOrganizer && !readOnly
  const today = dayKey(useNow(), timeZone)
  const names = organizerNames(goal.organizers, userId, nameOf)
  const percent = goal.saved === null ? null : savingsPercent(goal.saved, targetOf(goal))

  const update = (person: SavingsPerson) => {
    setUpdating(person)
    setSheetOpen(true)
  }
  return (
    <>
      <Card asChild padding="roomy">
        <section aria-labelledby={goalHeadingId(goal.id)} className="flex flex-col gap-5">
          <div className="flex items-start gap-2">
            <PiggyBank aria-hidden className="mt-1 size-5 shrink-0 text-saffron-ink" />
            <Heading
              id={goalHeadingId(goal.id)}
              tabIndex={-1}
              title={title}
              className="line-clamp-2 min-w-0 text-xl font-bold tracking-tight wrap-anywhere"
            >
              {title ?? t('savings.title')}
            </Heading>
            {/* In a list the heading above has it, once for all of them. */}
            {!title && (
              <GoodToKnow topic="savingsGoals" tip="savingsGoals" align="start" className="mt-1" />
            )}
            {canEdit && (
              <IconButton
                label={title ? t('savings.editNamed', { name: title }) : t('savings.edit')}
                icon={<Pencil />}
                size="sm"
                className="-my-1 -mr-2 ml-auto"
                onClick={() => setEditing(true)}
              />
            )}
          </div>

          {percent !== null && goal.saved !== null ? (
            <div className="flex flex-col gap-2">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="tabular text-3xl font-extrabold">
                  {formatSaved(goal, goal.saved)}
                </span>
                <span className="tabular text-mute">
                  {goal.targetCents !== null &&
                    t('savings.update.ofShare', { share: formatSaved(goal, goal.targetCents) })}
                  {goal.dueOn &&
                    ` ${t('savings.total.by', { date: formatDay(goal.dueOn, today) })}`}
                </span>
              </p>
              <ProgressBar
                value={percent / 100}
                tone={percent >= 100 ? 'olive' : 'saffron'}
                label={
                  title ? t('savings.total.labelNamed', { name: title }) : t('savings.total.label')
                }
                valueText={
                  goal.targetCents === null
                    ? formatPercent(goal.saved)
                    : t('savings.total.amount', {
                        saved: formatSaved(goal, goal.saved),
                        target: formatSaved(goal, goal.targetCents),
                      })
                }
              />
              {percent >= 100 && (
                <p className="text-sm font-semibold text-olive-ink">{t('savings.total.reached')}</p>
              )}
            </div>
          ) : goal.targetCents !== null ? (
            <p className="tabular text-mute">
              {t('savings.total.goal', { target: formatSaved(goal, goal.targetCents) })}
              {goal.dueOn && ` ${t('savings.total.by', { date: formatDay(goal.dueOn, today) })}`}
            </p>
          ) : (
            goal.dueOn && (
              <p className="tabular text-mute">
                {t('savings.total.due', { date: formatDay(goal.dueOn, today) })}
              </p>
            )
          )}

          {canEdit && goal.uncoveredCents > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[0.875rem] bg-saffron-soft px-3.5 py-2.5 text-sm text-saffron-ink">
              {t('savings.uncovered', { amount: formatSaved(goal, goal.uncoveredCents) })}
              <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                {t('savings.uncoveredAction')}
              </Button>
            </div>
          )}

          {mine ? (
            <MyProgress
              goal={goal}
              person={mine}
              today={today}
              together={percent !== null && percent >= 100}
              onUpdate={readOnly ? undefined : () => update(mine)}
            />
          ) : (
            <p className="text-sm text-mute">{t('savings.yours.none')}</p>
          )}

          <PeopleProgress
            groupId={groupId}
            goal={goal}
            viewerId={userId}
            first={title ? FIRST_IN_LIST : FIRST_PEOPLE}
            onUpdate={canEdit ? update : undefined}
          />

          <p className="flex items-start gap-2 border-t border-line pt-4 text-sm text-mute">
            {goal.peopleOpen && goal.totalOpen ? (
              <Eye aria-hidden className="mt-0.5 size-4 shrink-0" />
            ) : (
              <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" />
            )}
            <span>
              {visibilityLine(goal)}
              {!(goal.peopleOpen && goal.totalOpen) &&
                ` ${t('savings.visibility.organizers', { names })}`}
            </span>
          </p>
        </section>
      </Card>
      {updating && (
        <ProgressSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          groupId={groupId}
          goal={goal}
          person={goal.people.find((p) => p.userId === updating.userId) ?? updating}
          onReached={() => setParty((n) => n + 1)}
        />
      )}
      {canEdit && (
        <GoalSheet open={editing} onOpenChange={setEditing} groupId={groupId} goal={goal} />
      )}
      <Confetti fire={party} />
    </>
  )
}

function MyProgress({
  goal,
  person,
  today,
  together,
  onUpdate,
}: {
  goal: SavingsGoal
  person: SavingsPerson
  today: string
  /** The card already says the target is reached. */
  together: boolean
  onUpdate?: () => void
}) {
  const saved = person.saved ?? 0
  const share = shareOf(goal, person)
  const percent = savingsPercent(saved, share)
  const unit = goal.currency ? 10 ** minorUnits(goal.currency) : 1
  const weekly = weeklySavings(share - saved, today, goal.dueOn, unit)
  const line = goal.currency
    ? t('savings.people.amount', {
        saved: formatSaved(goal, saved),
        share: formatSaved(goal, share),
      })
    : t('savings.yours.percent', { percent: formatPercent(saved) })
  const note =
    saved > share
      ? t('savings.yours.extra', { amount: formatSaved(goal, saved - share) })
      : saved === share
        ? together
          ? null
          : doneLine(goal, null)
        : weekly !== null && goal.dueOn
          ? t('savings.yours.weekly', {
              amount: formatStep(goal, weekly),
              date: formatDay(goal.dueOn, today),
            })
          : null
  return (
    <div className="flex flex-col gap-3 rounded-[0.875rem] bg-sunken p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-mute">{t('savings.yours.label')}</p>
          <p className="tabular font-bold">{line}</p>
        </div>
        {onUpdate && (
          <Button variant={percent >= 100 ? 'secondary' : 'primary'} onClick={onUpdate}>
            {t('savings.update.action')}
          </Button>
        )}
      </div>
      <ProgressBar
        size="sm"
        className="bg-card"
        value={percent / 100}
        tone={percent >= 100 ? 'olive' : 'saffron'}
        label={t('savings.yours.label')}
        valueText={line}
      />
      {note && (
        <p
          className={percent >= 100 ? 'text-sm font-semibold text-olive-ink' : 'text-sm text-mute'}
        >
          {note}
        </p>
      )}
    </div>
  )
}

/** Everyone else, when the viewer may see them. */
function PeopleProgress({
  groupId,
  goal,
  viewerId,
  first,
  onUpdate,
}: {
  groupId: string
  goal: SavingsGoal
  viewerId: string
  /** Rows shown until asked for more. */
  first: number
  /** Organizers update people who are not on Potluck yet. */
  onUpdate?: (person: SavingsPerson) => void
}) {
  const people = usePeople()
  const nameOf = useNameOf(groupId)
  const [all, setAll] = useState(false)
  // Someone who just joined has no name here for a moment: their row waits for it.
  const naming = useIsFetching({ queryKey: moneyKeys.people() }) > 0
  const rows = goal.people
    .flatMap((p) =>
      p.saved === null || p.userId === viewerId || (naming && !people.has(p.userId))
        ? []
        : [{ ...p, saved: p.saved }],
    )
    .sort((a, b) => nameOf(a.userId).localeCompare(nameOf(b.userId)))
  if (rows.length === 0) return null
  // Never a button that only uncovers one more.
  const long = rows.length > first + 1
  const shown = all || !long ? rows : rows.slice(0, first)
  return (
    <div className="flex flex-col gap-1">
      <ul aria-label={t('savings.people.label')} className="flex flex-col gap-3">
        {shown.map((p) => {
          const info = people.get(p.userId)
          const name = nameOf(p.userId)
          const share = shareOf(goal, p)
          const percent = savingsPercent(p.saved, share)
          const text = goal.currency
            ? t('savings.people.amount', {
                saved: formatSaved(goal, p.saved),
                share: formatSaved(goal, share),
              })
            : formatPercent(p.saved)
          return (
            <li key={p.userId} className="flex items-center gap-3">
              <Avatar
                name={info?.display_name ?? name}
                seed={p.userId}
                src={avatarSrc(info?.avatar_path)}
                size="sm"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                {/* Two long amounts take a line of their own rather than run off a phone. */}
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                  <span className="max-w-full truncate font-semibold">{name}</span>
                  <span className="tabular text-mute">{text}</span>
                </p>
                <ProgressBar
                  size="sm"
                  value={percent / 100}
                  tone={percent >= 100 ? 'olive' : 'saffron'}
                  label={t('savings.people.personLabel', { name })}
                  valueText={text}
                />
              </div>
              {onUpdate && info?.is_placeholder && (
                <IconButton
                  label={t('savings.people.updateFor', { name })}
                  icon={<Pencil />}
                  size="sm"
                  className="-mr-2"
                  onClick={() => onUpdate(p)}
                />
              )}
            </li>
          )
        })}
      </ul>
      {long && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-4 self-start"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? t('common.showLess') : t('common.showMore')}
        </Button>
      )}
    </div>
  )
}
