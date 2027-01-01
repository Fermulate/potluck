import type { SavingsGoal, SavingsPerson } from '@potluck/api'
import { savingsSteps } from '@potluck/core'
import { intlLocale, t } from '@potluck/i18n'
import { Button, MoneyInput, Sheet, SheetContent } from '@potluck/ui'
import { Eye, EyeOff } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { useNameOf } from '@/features/expenses/money-data'
import { OfflineSaveNote } from '@/features/shell/offline'
import { useUserId } from '@/lib/auth'
import { errorCode } from '@/lib/errors'
import { useOnline } from '@/lib/online'
import {
  formatPercent,
  formatSaved,
  formatStep,
  savingsErrorMessage,
  shareOf,
  whoSees,
} from './format'
import { useOpenCount, useRefreshSavings, useSaveProgress } from './use-savings'

interface ProgressSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  goal: SavingsGoal
  /** Whose number: the viewer's, or someone's who is not on Potluck yet. */
  person: SavingsPerson
  /** Called after a save with the new number. */
  onSaved: (saved: number) => void
}

/**
 * Update a number: one tap on an amount to add, or type it. Who is going to see it is said first.
 */
export function ProgressSheet(props: ProgressSheetProps) {
  const session = useOpenCount(props.open)
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <ProgressForm key={session} {...props} />
    </Sheet>
  )
}

function ProgressForm({ onOpenChange, groupId, goal, person, onSaved }: ProgressSheetProps) {
  const viewerId = useUserId()
  const nameOf = useNameOf()
  const online = useOnline()
  const formId = useId()
  const save = useSaveProgress(groupId, goal)
  const refresh = useRefreshSavings(groupId)
  const previous = person.saved ?? 0
  const share = shareOf(goal, person)
  const mine = person.userId === viewerId
  const name = nameOf(person.userId)
  const amounts = goal.tracks === 'amount'

  const [value, setValue] = useState<number | null>(previous || (amounts ? null : 0))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (saved: number) => {
    setBusy(true)
    setError(null)
    const done = saved >= share
    const message = done
      ? t('savings.yours.done')
      : amounts
        ? t('savings.update.saved', {
            saved: formatSaved(goal, saved),
            share: formatSaved(goal, share),
          })
        : t('savings.update.savedPercent', { percent: formatPercent(saved) })
    try {
      await save({ saved, previous, userId: mine ? undefined : person.userId, message })
      onOpenChange(false)
      onSaved(saved)
    } catch (cause) {
      if (errorCode(cause) === 'savings_visibility_changed') {
        // The line about who sees it updates with the goal; the number waits for another yes.
        await refresh()
        setError(t('savings.update.changed'))
      } else {
        setError(savingsErrorMessage(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  const title = amounts
    ? mine
      ? t('savings.update.title')
      : t('savings.update.titleFor', { name })
    : mine
      ? t('savings.update.percentTitle')
      : t('savings.update.percentTitleFor', { name })

  const steps = goal.currency ? savingsSteps(previous, share, goal.currency) : []
  const disabled = busy || !online

  return (
    <SheetContent
      title={title}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <div className="flex flex-col gap-2">
          <OfflineSaveNote />
          <Button
            type="submit"
            form={formId}
            size="lg"
            block
            loading={busy}
            disabled={!online || value === null}
          >
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          if (value !== null && !disabled) void submit(value)
        }}
      >
        <p className="flex items-start gap-2 text-sm text-mute">
          {goal.peopleOpen ? (
            <Eye aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" />
          )}
          {whoSees(goal, viewerId, nameOf)}
        </p>

        {goal.currency ? (
          <div className="flex flex-col items-center gap-1 py-2">
            <MoneyInput
              value={value}
              onValueChange={setValue}
              currency={goal.currency}
              locale={intlLocale()}
              label={t('savings.update.amountLabel')}
              className="w-full"
            />
            <p className="tabular text-sm text-mute">
              {t('savings.update.ofShare', { share: formatSaved(goal, share) })}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 py-2">
            <output className="tabular text-5xl leading-none font-extrabold" aria-hidden>
              {formatPercent(value ?? 0)}
            </output>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={value ?? 0}
              onChange={(e) => setValue(Number(e.target.value))}
              aria-label={t('savings.update.percentLabel')}
              aria-valuetext={formatPercent(value ?? 0)}
              className="h-11 w-full cursor-pointer accent-tomato"
            />
          </div>
        )}

        {(steps.length > 0 || previous < share) && (
          <div className="flex flex-wrap justify-center gap-2">
            {steps.map((step) => (
              <Button
                key={step}
                variant="secondary"
                disabled={disabled}
                onClick={() => void submit(previous + step)}
              >
                {t('savings.update.add', { amount: formatStep(goal, step) })}
              </Button>
            ))}
            {previous < share && (
              <Button variant="secondary" disabled={disabled} onClick={() => void submit(share)}>
                {mine ? t('savings.update.all') : t('savings.update.allFor')}
              </Button>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm font-medium text-tomato-ink">
            {error}
          </p>
        )}
      </form>
    </SheetContent>
  )
}
