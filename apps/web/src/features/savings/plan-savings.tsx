import { t } from '@potluck/i18n'
import { Button } from '@potluck/ui'
import { PiggyBank } from 'lucide-react'
import { useState } from 'react'
import { GoalSheet } from './goal-sheet'
import { SavingsCard } from './savings-card'
import { useGroupSavings } from './use-savings'

/**
 * The plan's savings goal, or one quiet button to start one. `open` is false once the plan is
 * over or called off: a goal it already has stays, but there is nothing new to save up for.
 */
export function PlanSavings({
  groupId,
  event,
  readOnly,
  open,
}: {
  groupId: string
  event: { id: string; title: string }
  readOnly: boolean
  open: boolean
}) {
  const goals = useGroupSavings(groupId)
  const [creating, setCreating] = useState(false)
  if (!goals.data) {
    return goals.isError ? <SavingsLoadFailed onRetry={() => void goals.refetch()} /> : null
  }
  const goal = goals.data.find((g) => g.eventId === event.id)
  if (goal) return <SavingsCard groupId={groupId} goal={goal} readOnly={readOnly} />
  if (readOnly || !open) return null
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        leadingIcon={<PiggyBank aria-hidden />}
        onClick={() => setCreating(true)}
      >
        {t('savings.startPlan')}
      </Button>
      <GoalSheet open={creating} onOpenChange={setCreating} groupId={groupId} event={event} />
    </>
  )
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
