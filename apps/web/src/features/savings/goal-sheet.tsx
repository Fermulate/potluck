import {
  createSavingsGoal,
  deleteSavingsGoal,
  planQueries,
  updateSavingsGoal,
  type MoneyMember,
  type SavingsGoal,
  type SavingsSplit,
  type SavingsTracks,
} from '@potluck/api'
import { splitEqual, weeklySavings } from '@potluck/core'
import { formatMoney, intlLocale, t } from '@potluck/i18n'
import {
  Avatar,
  Button,
  Checkbox,
  cn,
  ConfirmDialog,
  Field,
  Input,
  MoneyInput,
  SegmentedControl,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
  focusUnread,
} from '@potluck/ui'
import { amountProblem } from '@/features/expenses/form/amount-problem'
import { useQuery } from '@tanstack/react-query'
import { Check, X } from 'lucide-react'
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { CompactMoneyInput } from '@/features/expenses/form/compact-inputs'
import { CurrencyPicker } from '@/features/expenses/form/currency-picker'
import { useMoneyGroup, useNameOf } from '@/features/expenses/money-data'
import { todayIn } from '@/features/expenses/format'
import { GoodToKnow } from '@/features/help/help'
import { useViewer } from '@/features/plans/viewer'
import { OfflineSaveNote } from '@/features/shell/offline'
import { errorCode, isNetworkError } from '@/lib/errors'
import { useOnline } from '@/lib/online'
import { avatarSrc } from '@/lib/queries'
import { newRequestId } from '@/lib/request-id'
import { supabase } from '@/lib/supabase'
import {
  goalHeadingId,
  lastDueDay,
  organizerNames,
  savingsErrorMessage,
  visibilityLine,
} from './format'
import { useOpenCount, useRefreshSavings } from './use-savings'

interface GoalSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  /** Editing this goal; without it the sheet makes a new one. */
  goal?: SavingsGoal
  /** The plan a new goal is for. */
  event?: { id: string; title: string }
}

/** Make or edit a savings goal. */
export function GoalSheet(props: GoalSheetProps) {
  const session = useOpenCount(props.open)
  const group = useMoneyGroup(props.groupId).data
  // Who said they cannot come to the plan. A poll has no answers yet, and the form opens without
  // them if they do not load.
  const planId = props.event?.id
  const rsvps = useQuery({ ...planQueries.rsvps(supabase, planId ?? ''), enabled: !!planId })
  const title = props.goal ? t('savings.form.editTitle') : t('savings.form.createTitle')
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      {group && !(planId && rsvps.isPending) ? (
        <GoalForm
          key={session}
          {...props}
          title={title}
          groupCurrency={group.currency}
          members={group.members.filter((m) => !m.deleted_at)}
          notComing={(rsvps.data ?? [])
            .filter((a) => a.status === 'declined')
            .map((a) => a.user_id)}
        />
      ) : (
        <SheetContent title={title} closeLabel={t('common.close')}>
          <Skeleton className="h-64" />
        </SheetContent>
      )}
    </Sheet>
  )
}

type Problem = 'name' | 'target' | 'people' | 'due'

/** As the database has it (`private.check_savings_name`). */
const NAME_MAX = 60

function GoalForm({
  onOpenChange,
  groupId,
  goal,
  event,
  title,
  groupCurrency,
  members,
  notComing,
}: GoalSheetProps & {
  title: string
  groupCurrency: string
  members: MoneyMember[]
  /** Left out of a new goal until someone ticks them. */
  notComing: string[]
}) {
  const { userId, timeZone } = useViewer()
  const nameOf = useNameOf(groupId)
  const online = useOnline()
  const formId = useId()
  const refresh = useRefreshSavings(groupId)
  const [requestId] = useState(newRequestId)

  const [name, setName] = useState(goal?.name ?? '')
  const [tracks, setTracks] = useState<SavingsTracks>(goal?.tracks ?? 'amount')
  const [currency, setCurrency] = useState(goal?.currency ?? groupCurrency)
  const [target, setTarget] = useState<number | null>(goal?.targetCents ?? null)
  const [dueOn, setDueOn] = useState(goal?.dueOn ?? '')
  const [split, setSplit] = useState<SavingsSplit>(goal?.split ?? 'equal')
  const [picked, setPicked] = useState(
    () =>
      new Set(
        goal
          ? goal.people.map((p) => p.userId)
          : members.map((m) => m.id).filter((id) => !notComing.includes(id)),
      ),
  )
  const [exact, setExact] = useState<Record<string, number | null>>(() =>
    Object.fromEntries(
      (goal?.split === 'exact' ? goal.people : []).map((p) => [p.userId, p.shareCents]),
    ),
  )
  const [peopleOpen, setPeopleOpen] = useState(goal?.peopleOpen ?? true)
  const [totalOpen, setTotalOpen] = useState(goal?.totalOpen ?? true)

  const [pickingCurrency, setPickingCurrency] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A new goal may have been made even though the reply never came. The fields hold still, as
  // while it is being saved, so trying again (same request id) gets that goal back, not one that
  // differs from the screen.
  const [unreached, setUnreached] = useState(false)

  const forPlan = !!(event ?? goal?.eventId)
  const amounts = tracks === 'amount'
  const ids = members.filter((m) => picked.has(m.id)).map((m) => m.id)
  const even = amounts && target ? splitEqual(target, ids) : null
  const equalShares = even?.ok ? even.shares : {}
  const handedOut = ids.reduce((sum, id) => sum + (exact[id] ?? 0), 0)
  const left = (target ?? 0) - handedOut
  const money = (cents: number) => formatMoney(cents, currency)

  const organizers =
    goal?.organizers ??
    members.filter((m) => m.role !== 'member' || m.id === userId).map((m) => m.id)

  const today = todayIn(timeZone)

  // Every equal share needs at least one cent; an exact one needs a number.
  const unshared =
    amounts &&
    !!target &&
    (split === 'equal' ? target < ids.length : left === 0 && ids.some((id) => !exact[id]))
  // What is wrong with who is in, said next to the heading so it shows however long the list is.
  const handingOut = amounts && split === 'exact' && left !== 0
  const peopleProblem =
    ids.length === 0
      ? t('savings.form.peopleRequired')
      : handingOut
        ? left > 0
          ? t('savings.form.left', { amount: money(left) })
          : t('savings.form.over', { amount: money(-left) })
        : split === 'exact' && unshared
          ? t('savings.form.shareMissing')
          : null
  // A goal whose day has passed since can keep it.
  const newDue = dueOn !== (goal?.dueOn ?? '') ? dueOn : ''
  const lastDay = lastDueDay(today)
  const dueProblem = !newDue
    ? null
    : newDue.length > 10 || newDue > lastDay
      ? t('savings.form.dueTooFar')
      : newDue < today
        ? t('savings.form.duePassed')
        : null

  const check = (): Problem | null => {
    if (!forPlan && !name.trim()) return 'name'
    if (amounts && (!target || (split === 'equal' && unshared))) return 'target'
    if (peopleProblem) return 'people'
    if (!forPlan && dueProblem) return 'due'
    return null
  }

  const submit = async (confirmReveal = false) => {
    if (focusUnread(document.getElementById(formId))) return
    const found = check()
    setProblem(found)
    setError(null)
    if (found) {
      // After the list has opened up, when that is where the problem is.
      setTimeout(() => {
        const spot = document.getElementById(`${formId}-${found}`)
        // The line about shares sticks to the top, so bring the list under it back too.
        if (found === 'people') scrollSheetTo(spot?.closest('[role="group"]'))
        spot?.focus()
      })
      return
    }
    const settings = {
      name: forPlan ? null : name.trim(),
      targetCents: amounts ? target : null,
      split: amounts ? split : ('equal' as const),
      people: ids.map((id) => ({ userId: id, shareCents: exact[id] ?? 0 })),
      dueOn: forPlan ? null : dueOn || null,
      peopleOpen,
      totalOpen,
    }
    setBusy(true)
    setUnreached(false)
    let created: string | null = null
    try {
      if (goal) {
        await updateSavingsGoal(supabase, goal.id, settings, { confirmReveal })
      } else {
        created = await createSavingsGoal(supabase, {
          ...settings,
          groupId,
          eventId: event?.id ?? null,
          tracks,
          currency: amounts ? currency : null,
          requestId,
        })
      }
      onOpenChange(false)
      toast.success(goal ? t('savings.form.saved') : t('savings.form.created'))
      await refresh()
      // The button that opened this is gone: carry on from the new goal, not the top of the page.
      if (created) {
        const heading = goalHeadingId(created)
        setTimeout(() => document.getElementById(heading)?.focus(), 50)
      }
    } catch (cause) {
      // Asked only when it matters: the server knows whether anyone has entered a number yet.
      if (errorCode(cause) === 'savings_reveal_unconfirmed') setRevealing(true)
      else if (!goal && isNetworkError(cause)) setUnreached(true)
      else setError(savingsErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    try {
      await deleteSavingsGoal(supabase, goal!.id)
    } catch (cause) {
      toast.error(savingsErrorMessage(cause))
      throw cause
    }
    onOpenChange(false)
    toast(t('savings.form.deleted'))
    await refresh()
  }

  return (
    <SheetContent
      title={title}
      description={event?.title}
      closeLabel={t('common.close')}
      footer={
        <div className="flex flex-col gap-2">
          {error && (
            <p role="alert" className="text-sm font-medium text-tomato-ink">
              {error}
            </p>
          )}
          <OfflineSaveNote failed={unreached} />
          <Button type="submit" form={formId} size="lg" block loading={busy} disabled={!online}>
            {unreached ? t('common.retry') : goal ? t('common.save') : t('savings.form.create')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        noValidate
        className="flex flex-col gap-6 pt-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          if (online && !busy) void submit()
        }}
      >
        <fieldset disabled={unreached || (busy && !goal)} className="contents">
          {!forPlan && (
            <Field
              id={`${formId}-name`}
              label={t('savings.form.nameLabel')}
              error={problem === 'name' && !name.trim() && t('savings.form.nameRequired')}
            >
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('savings.form.namePlaceholder')}
                maxLength={NAME_MAX}
                autoFocus={!goal}
              />
            </Field>
          )}

          {!goal && (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-semibold">{t('savings.form.tracksLabel')}</span>
              <SegmentedControl<SavingsTracks>
                block
                label={t('savings.form.tracksLabel')}
                value={tracks}
                onValueChange={setTracks}
                options={[
                  { value: 'amount', label: t('savings.form.tracks.amount') },
                  { value: 'percent', label: t('savings.form.tracks.percent') },
                ]}
              />
              <p className="text-sm text-mute">{t(`savings.form.tracksHint.${tracks}`)}</p>
            </div>
          )}

          {amounts && (
            <Field
              id={`${formId}-target`}
              label={t('savings.form.targetLabel')}
              error={
                problem === 'target' &&
                (!target
                  ? t('savings.form.targetRequired')
                  : split === 'equal' && unshared && t('savings.form.shareMissing'))
              }
            >
              <MoneyInput
                autoFocus={!goal && forPlan}
                value={target}
                onValueChange={setTarget}
                currency={currency}
                problemText={(problem, max) => amountProblem(problem, currency, max)}
                locale={intlLocale()}
                // People's numbers are in this currency, so it stays once the goal exists.
                onCurrencyPress={goal ? undefined : () => setPickingCurrency(true)}
                currencyButtonLabel={`${t('savings.form.currencyLabel')}, ${currency}`}
                className="w-full rounded-input bg-sunken px-4 py-5"
              />
            </Field>
          )}

          <Disclosure
            label={t('savings.form.who')}
            summary={peopleSummary({
              count: ids.length,
              amounts,
              split,
              shares: Object.values(equalShares),
              money,
            })}
            forceOpen={problem === 'people'}
            problem={problem === 'people' || handingOut ? peopleProblem : null}
            problemId={`${formId}-people`}
          >
            {amounts && (
              <SegmentedControl<SavingsSplit>
                block
                size="sm"
                label={t('savings.form.split.label')}
                value={split}
                onValueChange={(next) => {
                  // Shares that no longer fit the target or the people start over from equal ones.
                  if (next === 'exact' && left !== 0) setExact(equalShares)
                  setSplit(next)
                }}
                options={[
                  { value: 'equal', label: t('savings.form.split.equal') },
                  { value: 'exact', label: t('savings.form.split.exact') },
                ]}
              />
            )}
            <ul className="flex flex-col">
              {members.map((m) => {
                const inGoal = picked.has(m.id)
                const label = nameOf(m.id)
                return (
                  <li key={m.id} className="flex min-h-12 items-center gap-3">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-1.5">
                      <Checkbox
                        aria-label={label}
                        checked={inGoal}
                        onCheckedChange={(on) => {
                          const next = new Set(picked)
                          if (on) next.add(m.id)
                          else next.delete(m.id)
                          setPicked(next)
                        }}
                      />
                      <Avatar
                        name={m.display_name}
                        seed={m.id}
                        src={avatarSrc(m.avatar_path)}
                        size="sm"
                      />
                      <span className="truncate text-[0.9375rem] font-medium">{label}</span>
                    </label>
                    {inGoal && amounts && split === 'exact' && (
                      <CompactMoneyInput
                        aria-label={t('savings.form.shareOf', { name: label })}
                        value={exact[m.id] ?? null}
                        onValueChange={(cents) => setExact((all) => ({ ...all, [m.id]: cents }))}
                        currency={currency}
                        locale={intlLocale()}
                        className="w-28"
                      />
                    )}
                    {inGoal && amounts && split === 'equal' && equalShares[m.id] !== undefined && (
                      <span className="tabular text-sm text-mute">{money(equalShares[m.id]!)}</span>
                    )}
                  </li>
                )
              })}
            </ul>
            {goal?.people.some((p) => !!p.saved && !picked.has(p.userId)) && (
              <p role="status" className="text-sm text-mute">
                {t('savings.form.takenOut')}
              </p>
            )}
          </Disclosure>

          {!forPlan && (
            <Field
              id={`${formId}-due`}
              label={t('savings.form.dueLabel')}
              hint={
                // No weekly pace for the last two weeks, so no promise of one either.
                !dueOn || weeklySavings(1, today, dueOn) !== null
                  ? t('savings.form.dueHint')
                  : t('common.optional')
              }
              error={problem === 'due' && dueProblem}
            >
              <Input
                type="date"
                min={today}
                max={lastDay}
                value={dueOn}
                onChange={(e) => setDueOn(e.target.value)}
              />
            </Field>
          )}

          <Disclosure
            label={t('savings.form.visibility')}
            help={<GoodToKnow topic="savingsVisibility" tip="savingsVisibility" align="start" />}
            summary={visibilityLine({ peopleOpen, totalOpen })}
            // The switches and the preview say it then.
            summaryWhenOpen={false}
          >
            <AudienceSetting
              label={t('savings.form.peopleSetting')}
              open={peopleOpen}
              onChange={setPeopleOpen}
            />
            <AudienceSetting
              label={t('savings.form.totalSetting')}
              open={totalOpen}
              onChange={setTotalOpen}
            />
            <div aria-live="polite" className="rounded-[0.875rem] bg-sunken p-4 text-sm">
              <p>
                {t('savings.form.previewOrganizers', {
                  names: organizerNames(organizers, userId, nameOf),
                })}
              </p>
              <p className="mt-3">{t('savings.form.previewOthers')}</p>
              <ul className="mt-1.5 flex flex-col gap-1">
                <Sees what={t('savings.form.previewOwn')} yes />
                <Sees what={t('savings.form.previewPeople')} yes={peopleOpen} />
                <Sees what={t('savings.form.previewTotal')} yes={totalOpen} />
              </ul>
              {peopleOpen !== totalOpen && (
                <p className="mt-3 text-mute">
                  {peopleOpen ? t('savings.form.addsUp') : t('savings.form.givesAway')}
                </p>
              )}
            </div>
          </Disclosure>

          {goal ? (
            <Button
              variant="danger"
              className="self-start"
              disabled={busy || !online}
              onClick={() => setDeleting(true)}
            >
              {t('savings.form.delete')}
            </Button>
          ) : (
            <p className="text-sm text-mute">{t('savings.trackerNote')}</p>
          )}
        </fieldset>
      </form>

      <CurrencyPicker
        open={pickingCurrency}
        onOpenChange={setPickingCurrency}
        value={currency}
        groupCurrency={groupCurrency}
        spentAt={today}
        onSelect={setCurrency}
      />
      <ConfirmDialog
        open={revealing}
        onOpenChange={setRevealing}
        title={t('savings.form.revealTitle')}
        description={t('savings.form.revealConfirm')}
        confirmLabel={t('savings.form.revealAction')}
        cancelLabel={t('common.back')}
        closeLabel={t('common.close')}
        onConfirm={() => submit(true)}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        tone="danger"
        title={t('savings.form.deleteTitle')}
        description={t('savings.form.deleteConfirm')}
        confirmLabel={t('savings.form.delete')}
        cancelLabel={t('common.back')}
        closeLabel={t('common.close')}
        onConfirm={remove}
      />
    </SheetContent>
  )
}

/** Scrolls the sheet's own body, and nothing around it, so that `part` starts at its top. */
function scrollSheetTo(part: Element | null | undefined) {
  let body = part?.parentElement
  while (body && getComputedStyle(body).overflowY !== 'auto') body = body.parentElement
  if (part && body) {
    body.scrollTop += part.getBoundingClientRect().top - body.getBoundingClientRect().top
  }
}

function peopleSummary({
  count,
  amounts,
  split,
  shares,
  money,
}: {
  count: number
  amounts: boolean
  split: SavingsSplit
  shares: number[]
  money: (cents: number) => string
}): string {
  const people = t('savings.form.people', { count })
  if (!amounts) return people
  if (split === 'exact') return t('savings.form.exactShares', { people })
  if (shares.length === 0) return t('savings.form.equalShares', { people })
  const amount = money(Math.max(...shares))
  return shares.every((share) => share === shares[0])
    ? t('savings.form.each', { people, amount })
    : t('savings.form.aboutEach', { people, amount })
}

/** A setting with a good default: one line saying what it is, opened to change it. */
function Disclosure({
  label,
  summary,
  summaryWhenOpen = true,
  help,
  forceOpen = false,
  problem = null,
  problemId,
  children,
}: {
  label: string
  summary: string
  summaryWhenOpen?: boolean
  help?: ReactNode
  forceOpen?: boolean
  /** What keeps the form from saving. Takes the summary's place and stays in view. */
  problem?: string | null
  /** Id of that line, for moving there. */
  problemId?: string
  children: ReactNode
}) {
  const [opened, setOpened] = useState(false)
  const open = opened || forceOpen
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3">
      <div
        className={cn(
          'flex items-start justify-between gap-3 bg-card',
          problem && open && 'sticky top-0 z-10 py-2',
        )}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span id={id}>{label}</span>
            {help}
          </div>
          {problem ? (
            <p
              id={problemId}
              tabIndex={-1}
              role="status"
              className="mt-0.5 scroll-mt-10 text-sm font-semibold text-tomato-ink outline-none"
            >
              {problem}
            </p>
          ) : (
            (!open || summaryWhenOpen) && <p className="mt-0.5 text-sm text-mute">{summary}</p>
          )}
        </div>
        {!open && (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`${t('savings.form.change')}: ${label}`}
            onClick={() => setOpened(true)}
          >
            {t('savings.form.change')}
          </Button>
        )}
      </div>
      {open && children}
    </div>
  )
}

function AudienceSetting({
  label,
  open,
  onChange,
}: {
  label: string
  open: boolean
  onChange: (open: boolean) => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm">{label}</span>
      <SegmentedControl<'everyone' | 'organizers'>
        block
        size="sm"
        label={label}
        value={open ? 'everyone' : 'organizers'}
        onValueChange={(value) => onChange(value === 'everyone')}
        options={[
          { value: 'everyone', label: t('savings.form.everyone') },
          { value: 'organizers', label: t('savings.form.organizers') },
        ]}
      />
    </div>
  )
}

function Sees({ what, yes }: { what: string; yes: boolean }) {
  const Icon = yes ? Check : X
  return (
    <li className={cn('flex items-center gap-2', !yes && 'text-mute')}>
      <Icon aria-hidden className={cn('size-4 shrink-0', yes && 'text-olive-ink')} />
      {yes ? what : t('savings.form.previewNot', { what })}
    </li>
  )
}
