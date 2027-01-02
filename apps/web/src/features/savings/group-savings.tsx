import type { SavingsGoal } from '@potluck/api'
import { savingsPercent } from '@potluck/core'
import { t } from '@potluck/i18n'
import { Button, Card, ProgressBar } from '@potluck/ui'
import { Link } from '@tanstack/react-router'
import { ChevronRight, PiggyBank, Plus } from 'lucide-react'
import { useState } from 'react'
import { GoodToKnow } from '@/features/help/help'
import { useUserId } from '@/lib/auth'
import { progressText, shareOf, targetOf } from './format'
import { GoalSheet } from './goal-sheet'
import { SavingsCard } from './savings-card'

/** The quiet way in for a group that has no goals yet. Nothing until the goals have loaded. */
export function StartGroupSavings({
  groupId,
  goals,
}: {
  groupId: string
  goals: SavingsGoal[] | undefined
}) {
  const [creating, setCreating] = useState(false)
  if (!goals || goals.length > 0) return null
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="self-center"
        leadingIcon={<PiggyBank aria-hidden />}
        onClick={() => setCreating(true)}
      >
        {t('savings.startGroup')}
      </Button>
      <GoalSheet open={creating} onOpenChange={setCreating} groupId={groupId} />
    </>
  )
}

/**
 * A group's savings goals on its Plans tab, once there are any. A goal for a plan is a row that
 * opens the plan; one without a plan lives here.
 */
export function GroupSavings({
  groupId,
  goals,
  readOnly,
}: {
  groupId: string
  goals: SavingsGoal[]
  readOnly: boolean
}) {
  const [creating, setCreating] = useState(false)
  if (goals.length === 0) return null
  const forPlans = goals.filter((g) => g.eventId)
  const own = goals.filter((g) => !g.eventId)
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-bold">{t('savings.listTitle')}</h3>
          <GoodToKnow topic="savingsGoals" tip="savingsGoals" align="start" />
        </div>
        {!readOnly && (
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Plus aria-hidden />}
            onClick={() => setCreating(true)}
          >
            {t('savings.newGoal')}
          </Button>
        )}
      </div>
      <p className="-mt-1 px-1 text-sm text-mute">{t('savings.trackerNote')}</p>
      {own.map((goal) => (
        <SavingsCard
          key={goal.id}
          groupId={groupId}
          goal={goal}
          readOnly={readOnly}
          title={goal.name}
        />
      ))}
      {forPlans.length > 0 && (
        <Card padding="none" className="divide-y divide-line overflow-hidden">
          {forPlans.map((goal) => (
            <PlanGoalRow key={goal.id} goal={goal} />
          ))}
        </Card>
      )}
      <GoalSheet open={creating} onOpenChange={setCreating} groupId={groupId} />
    </section>
  )
}

/**
 * A plan's goal in one row: everyone together when the viewer may see it, and always their own
 * progress. The bar shows the first of the two; the words say both, so it stays out of the
 * link's name.
 */
function PlanGoalRow({ goal }: { goal: SavingsGoal }) {
  const viewerId = useUserId()
  const mine = goal.people.find((p) => p.userId === viewerId)
  const own =
    mine && mine.saved !== null ? { saved: mine.saved, target: shareOf(goal, mine) } : null
  const total = goal.saved === null ? null : { saved: goal.saved, target: targetOf(goal) }
  const bar = total ?? own
  const percent = bar ? savingsPercent(bar.saved, bar.target) : 0
  return (
    <Link
      to="/plans/$eventId"
      params={{ eventId: goal.eventId! }}
      className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-sunken/60"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="truncate font-semibold">{goal.name}</div>
        {bar && (
          <>
            <div aria-hidden>
              <ProgressBar
                size="sm"
                value={percent / 100}
                tone={percent >= 100 ? 'olive' : 'saffron'}
                label={goal.name}
              />
            </div>
            <div className="flex flex-wrap justify-between gap-x-3 tabular text-sm text-mute">
              {total && <div>{progressText(goal, total.saved, total.target)}</div>}
              {own && (
                <div>
                  {t('savings.yours.short', {
                    progress: progressText(goal, own.saved, own.target),
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-mute" />
    </Link>
  )
}
