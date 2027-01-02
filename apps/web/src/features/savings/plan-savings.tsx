import { t } from '@potluck/i18n'
import { Button } from '@potluck/ui'
import { PiggyBank } from 'lucide-react'
import { useState } from 'react'
import { GoalSheet } from './goal-sheet'
import { SavingsCard } from './savings-card'
import type { useGroupSavings } from './use-savings'

interface PlanSavingsProps {
  groupId: string
  event: { id: string; title: string }
  /** The group's goals, from `useGroupSavings`. */
  goals: ReturnType<typeof useGroupSavings>
}

/**
 * One quiet button, right under the plan's title, until the plan has a goal. The page leaves it
 * out when the plan is over, called off or read only: there is nothing new to save up for.
 */
export function StartPlanSavings({ groupId, event, goals }: PlanSavingsProps) {
  const [creating, setCreating] = useState(false)
  if (!goals.data || goals.data.some((g) => g.eventId === event.id)) return null
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="mt-3 -ml-3 self-start"
        leadingIcon={<PiggyBank aria-hidden />}
        onClick={() => setCreating(true)}
      >
        {t('savings.startPlan')}
      </Button>
      <GoalSheet open={creating} onOpenChange={setCreating} groupId={groupId} event={event} />
    </>
  )
}

/** The plan's savings goal, if it has one. It stays when the plan is over or called off. */
export function PlanSavings({
  groupId,
  event,
  goals,
  readOnly,
}: PlanSavingsProps & { readOnly: boolean }) {
  if (!goals.data) {
    return goals.isError ? <SavingsLoadFailed onRetry={() => void goals.refetch()} /> : null
  }
  const goal = goals.data.find((g) => g.eventId === event.id)
  return goal ? <SavingsCard groupId={groupId} goal={goal} readOnly={readOnly} /> : null
}

export function SavingsLoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-mute">
      {t('savings.loadFailed')}
      <Button variant="ghost" size="sm" onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </p>
  )
}
