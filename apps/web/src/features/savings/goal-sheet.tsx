import {
  createSavingsGoal,
  deleteSavingsGoal,
  updateSavingsGoal,
  type MoneyMember,
  type SavingsGoal,
  type SavingsSplit,
  type SavingsTracks,
} from '@potluck/api'
import { splitEqual } from '@potluck/core'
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
} from '@potluck/ui'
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
import { goalHeadingId, organizerNames, savingsErrorMessage, visibilityLine } from './format'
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
  const title = props.goal ? t('savings.form.editTitle') : t('savings.form.createTitle')
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      {group ? (
        <GoalForm
          key={session}
          {...props}
          title={title}
          groupCurrency={group.currency}
          members={group.members.filter((m) => !m.deleted_at)}
        />
      ) : (
        <SheetContent title={title} closeLabel={t('common.close')}>
          <Skeleton className="h-64" />
        </SheetContent>
      )}
    </Sheet>
  )
}

type Problem = 'name' | 'target' | 'people'

function GoalForm({
  onOpenChange,
  groupId,
  goal,
  event,
  title,
  groupCurrency,
  members,
}: GoalSheetProps & { title: string; groupCurrency: string; members: MoneyMember[] }) {
  const { userId, timeZone } = useViewer()
  const nameOf = useNameOf()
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
    () => new Set(goal ? goal.people.map((p) => p.userId) : members.map((m) => m.id)),
  )
  const [exact, setExact] = useState<Record<string, number | null>>(() =>
    Object.fromEntries((goal?.people ?? []).map((p) => [p.userId, p.shareCents])),
  )
  const [peopleOpen, setPeopleOpen] = useState(goal?.peopleOpen ?? true)
  const [totalOpen, setTotalOpen] = useState(goal?.totalOpen ?? true)

  const [pickingCurrency, setPickingCurrency] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A new goal may have been made even though the reply never came. The fields hold still so
  // trying again (same request id) gets that goal back, not one that differs from the screen.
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

  const check = (): Problem | null => {
    if (!forPlan && !name.trim()) return 'name'
    if (amounts && !target) return 'target'
    if (ids.length === 0 || (amounts && split === 'exact' && left !== 0)) return 'people'
    return null
  }

  const submit = async (confirmReveal = false) => {
    const found = check()
    setProblem(found)
    setError(null)
    if (found) {
      if (found !== 'people') document.getElementById(`${formId}-${found}`)?.focus()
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
        <fieldset disabled={unreached} className="contents">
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
                maxLength={120}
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
              error={problem === 'target' && !target && t('savings.form.targetRequired')}
            >
              <MoneyInput
                value={target}
                onValueChange={setTarget}
                currency={currency}
                locale={intlLocale()}
                // People's numbers are in this currency, so it stays once the goal exists.
                onCurrencyPress={goal ? undefined : () => setPickingCurrency(true)}
                currencyButtonLabel={`${t('savings.form.currencyLabel')}, ${currency}`}
                className="w-full rounded-input bg-sunken py-5"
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
          >
            {amounts && (
              <SegmentedControl<SavingsSplit>
                block
                size="sm"
                label={t('savings.form.split.label')}
                value={split}
                onValueChange={(next) => {
                  if (next === 'exact' && ids.every((id) => !exact[id])) setExact(equalShares)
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
            {amounts && split === 'exact' && left !== 0 && (
              <p role="status" className="text-right text-sm font-semibold text-tomato-ink">
                {left > 0
                  ? t('savings.form.left', { amount: money(left) })
                  : t('savings.form.over', { amount: money(-left) })}
              </p>
            )}
            {problem === 'people' && ids.length === 0 && (
              <p role="alert" className="text-sm font-medium text-tomato-ink">
                {t('savings.form.peopleRequired')}
              </p>
            )}
            {goal?.people.some((p) => !!p.saved && !picked.has(p.userId)) && (
              <p role="status" className="text-sm text-mute">
                {t('savings.form.takenOut')}
              </p>
            )}
          </Disclosure>

          {!forPlan && (
            <Field label={t('savings.form.dueLabel')} hint={t('savings.form.dueHint')}>
              <Input
                type="date"
                min={todayIn(timeZone)}
                value={dueOn}
                onChange={(e) => setDueOn(e.target.value)}
              />
            </Field>
          )}

          <Disclosure
            label={t('savings.form.visibility')}
            help={<GoodToKnow topic="savingsVisibility" tip="savingsVisibility" align="start" />}
            summary={visibilityLine({ peopleOpen, totalOpen })}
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
        spentAt={todayIn(timeZone)}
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
  help,
  forceOpen = false,
  children,
}: {
  label: string
  summary: string
  help?: ReactNode
  forceOpen?: boolean
  children: ReactNode
}) {
  const [opened, setOpened] = useState(false)
  const open = opened || forceOpen
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span id={id}>{label}</span>
            {help}
          </div>
          <p className="mt-0.5 text-sm text-mute">{summary}</p>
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
