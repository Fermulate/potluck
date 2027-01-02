import type { SavingsGoal, SavingsPerson } from '@potluck/api'
import { savingsSteps } from '@potluck/core'
import { intlLocale, t } from '@potluck/i18n'
import { Button, Field, focusUnread, MoneyInput, Sheet, SheetContent } from '@potluck/ui'
import { amountProblem } from '@/features/expenses/form/amount-problem'
import { Eye, EyeOff } from 'lucide-react'
import { useCallback, useId, useState, type FormEvent } from 'react'
import { useNameOf } from '@/features/expenses/money-data'
import { OfflineSaveNote } from '@/features/shell/offline'
import { useUserId } from '@/lib/auth'
import { errorCode } from '@/lib/errors'
import { useOnline } from '@/lib/online'
import {
  doneLine,
  formatPercent,
  formatSaved,
  formatStep,
  savingsErrorMessage,
  seenByMore,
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
  /** Called after a save that got them, or everyone together, all the way. */
  onReached: () => void
}

/**
 * Update a number: type it, or tap an amount to add to it, then save. Who is going to see it is
 * said first.
 */
export function ProgressSheet(props: ProgressSheetProps) {
  const session = useOpenCount(props.open)
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <ProgressForm key={session} {...props} />
    </Sheet>
  )
}

function ProgressForm({ onOpenChange, groupId, goal, person, onReached }: ProgressSheetProps) {
  const viewerId = useUserId()
  const nameOf = useNameOf(groupId)
  const online = useOnline()
  const formId = useId()
  // Who sees the number, as the sheet said when it opened: it never changes under someone typing.
  // Null takes the goal as it is now, for the second look after more people can see it.
  const [shown, setShown] = useState<SavingsGoal | null>(goal)
  if (shown === null) setShown(goal)
  const told = shown ?? goal
  const save = useSaveProgress(groupId, goal, told)
  const refresh = useRefreshSavings(groupId)
  const previous = person.saved ?? 0
  const share = shareOf(goal, person)
  const mine = person.userId === viewerId
  const name = nameOf(person.userId)
  const amounts = goal.tracks === 'amount'

  // An empty field reads as zero, and only a number that changes something can be saved.
  const [typed, setTyped] = useState<number | null>(previous || (amounts ? null : 0))
  const value = typed ?? 0
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Typing replaces what is there; the amounts below add to it.
  const field = useCallback((input: HTMLInputElement | null) => input?.select(), [])

  const submit = async () => {
    if (focusUnread(document.getElementById(formId))) return
    if (seenByMore(told, goal)) {
      setShown(goal)
      setError(t('savings.update.changed'))
      return
    }
    const saved = value
    setBusy(true)
    setError(null)
    const message =
      saved >= share
        ? doneLine(goal, mine ? null : name)
        : amounts
          ? t('savings.update.saved', {
              saved: formatSaved(goal, saved),
              share: formatSaved(goal, share),
            })
          : t('savings.update.savedPercent', { percent: formatPercent(saved) })
    try {
      const { together } = await save({
        saved,
        previous,
        userId: mine ? undefined : person.userId,
        message,
      })
      onOpenChange(false)
      // All the way counts once, when it happens.
      if (together || (previous < share && saved >= share)) onReached()
    } catch (cause) {
      if (errorCode(cause) === 'savings_visibility_changed') {
        // It changed this very moment: the same second look, once the goal is fresh.
        await refresh()
        setShown(null)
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
  const canSave = online && value !== previous

  return (
    <SheetContent
      title={title}
      closeLabel={t('common.close')}
      size="sm"
      footer={
        <div className="flex flex-col gap-2">
          <OfflineSaveNote />
          <Button type="submit" form={formId} size="lg" block loading={busy} disabled={!canSave}>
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
          if (canSave && !busy) void submit()
        }}
      >
        <p className="flex items-start gap-2 text-sm text-mute">
          {told.peopleOpen ? (
            <Eye aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" />
          )}
          {whoSees(told, viewerId, nameOf)}
        </p>

        {goal.currency ? (
          <div className="flex flex-col items-center gap-1 py-2">
            <Field
              label={t('savings.update.amountLabel')}
              hideLabel
              className="w-full items-center"
            >
              <MoneyInput
                ref={field}
                autoFocus
                value={typed}
                onValueChange={setTyped}
                currency={goal.currency}
                problemText={(problem, max) => amountProblem(problem, goal.currency!, max)}
                locale={intlLocale()}
                className="w-full"
              />
            </Field>
            <p className="tabular text-sm text-mute">
              {t('savings.update.ofShare', { share: formatSaved(goal, share) })}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 py-2">
            <output className="tabular text-5xl leading-none font-extrabold" aria-hidden>
              {formatPercent(value)}
            </output>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              autoFocus
              value={value}
              onChange={(e) => setTyped(Number(e.target.value))}
              aria-label={t('savings.update.percentLabel')}
              aria-valuetext={formatPercent(value)}
              className="h-11 w-full cursor-pointer accent-tomato"
            />
          </div>
        )}

        {(steps.length > 0 || previous < share) && (
          <div className="flex flex-wrap justify-center gap-2">
            {steps.map((step) => (
              <Button key={step} variant="secondary" onClick={() => setTyped(value + step)}>
                {t('savings.update.add', { amount: formatStep(goal, step) })}
              </Button>
            ))}
            {previous < share && (
              <Button variant="secondary" onClick={() => setTyped(share)}>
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
