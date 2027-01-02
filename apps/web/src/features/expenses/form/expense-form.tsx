import { avatarSrc } from '@/lib/queries'
import {
  attachmentQueries,
  categoryHistoryQueryOptions,
  createExpense,
  createExpenseWithAttachments,
  MAX_ATTACHMENTS,
  moneyKeys,
  moneyQueries,
  myBlocksQueryOptions,
  removeReceiptFiles,
  setDefaultSplit,
  updateExpense,
  updateRecurring,
  type ExpensePayload,
  type ExpenseWithSplits,
  type MoneyGroup,
  type MoneyMember,
  type RecurrenceValue,
  type RecurringExpense,
  type RecurringUpdate,
} from '@potluck/api'
import {
  RECURRENCES,
  can,
  nextOccurrence,
  parentCategory,
  suggestCategory,
  type CategoryId,
  type HomeStarter,
  type TopCategoryId,
} from '@potluck/core'
import { formatDate, formatMoney, intlLocale, t } from '@potluck/i18n'
import {
  Avatar,
  Button,
  Checkbox,
  EmptyState,
  Field,
  Input,
  MoneyInput,
  MoreOptions,
  Select,
  Skeleton,
  Switch,
  TextArea,
  UnreadCount,
  cn,
  toast,
  useMediaQuery,
  focusUnread,
} from '@potluck/ui'
import { amountProblem } from './amount-problem'
import { memberName } from '@/features/groups/people'
import { AddPlaceholderSheet } from '@/features/groups/placeholders'
import { Help } from '@/features/help/help'
import { joinNames } from '@/features/plans/format'
import { Money } from '../money'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CalendarHeart, Repeat } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useUserId } from '@/lib/auth'
import { errorCode, isNetworkError } from '@/lib/errors'
import { useOnline, useWarnBeforeUnload } from '@/lib/online'
import { OfflineSaveNote } from '@/features/shell/offline'
import { useDiscardGuard } from '@/features/shell/use-discard-guard'
import { newRequestId } from '@/lib/request-id'
import { supabase } from '@/lib/supabase'
import { openMemberIds, templateAsExpense } from '@/features/recurring/template'
import { LoadProblem } from '@/features/shell/load-problem'
import { loadProblem } from '@/features/shell/load-state'
import { departedMembers } from '../expense-math'
import { categoryLabel, todayIn } from '../format'
import { groupTitle } from '../format'
import { MoneyPageShell } from '../money-page-shell'
import {
  invalidateMoney,
  moneyErrorMessage,
  useMoneyGroup,
  usePeople,
  useTimeZone,
} from '../money-data'
import { blockedOnExpense } from './block-conflict'
import { CategoryPicker } from './category-picker'
import { ConversionPreview } from './conversion-preview'
import { CurrencyPicker } from './currency-picker'
import { PayersField } from './payers-sheet'
import {
  checkDraftPayers,
  payerIds,
  payersErrorText,
  payersFromExpense,
  payersPayload,
  type PayersDraft,
} from './payers-state'
import { QuickSplit } from './quick-split'
import { AttachmentsField } from '../receipts/attachments-field'
import {
  addDrafts,
  attachmentsChanged,
  draftsFromStored,
  saveAttachments,
  uploadDrafts,
  type AttachmentDraft,
} from '../receipts/attachments-state'
import { ScanReceipt, type ScanResult } from '../receipts/scan-receipt'
import { SplitEditor } from './split-editor'
import {
  defaultFromDraft,
  draftFromExpense,
  draftPeople,
  effectiveAmount,
  formerParticipants,
  initialDraft,
  isEqualBetweenAll,
  itemsPayload,
  matchesDefault,
  previewSplit,
  sameSplit,
  splitErrorText,
  splitsPayload,
  type SplitDraft,
} from './split-state'

export type ExpenseFormProps =
  | {
      mode: 'create'
      groupId: string
      eventId?: string
      /** A home group's monthly bill to start from (rent or utilities). */
      preset?: HomeStarter
      onDone: (expenseId: string) => void
      onClose: () => void
    }
  | {
      mode: 'edit'
      expense: ExpenseWithSplits
      onDone: (expenseId: string) => void
      onClose: () => void
    }
  | {
      /** A repeating expense: changes apply to the expenses still to come. */
      mode: 'recurring'
      template: RecurringExpense
      /** Skip, pause and stop, shown under the schedule. */
      actions?: ReactNode
      onDone: (recurringId: string) => void
      onClose: () => void
    }

const formTitle = (mode: ExpenseFormProps['mode']) =>
  mode === 'create'
    ? t('expenses.form.newTitle')
    : mode === 'edit'
      ? t('expenses.form.editTitle')
      : t('expenses.recurring.editTitle')

export function ExpenseForm(props: ExpenseFormProps) {
  const groupId =
    props.mode === 'create'
      ? props.groupId
      : props.mode === 'edit'
        ? props.expense.group_id
        : props.template.group_id
  const me = useUserId()
  const group = useMoneyGroup(groupId)
  const title = formTitle(props.mode)

  if (group.data?.archived_at) {
    // Archived groups are read only: say so instead of a form the server would refuse.
    return (
      <MoneyPageShell title={title} onClose={props.onClose} width="lg">
        <div className="px-4 py-10 md:px-8">
          <EmptyState
            illustration="🗄️"
            title={t('expenses.form.archivedTitle')}
            description={t('expenses.form.archived', { group: groupTitle(group.data, me) })}
            action={
              <Button asChild variant="secondary">
                <Link to="/groups/$groupId" params={{ groupId }}>
                  {t('expenses.form.backToGroup')}
                </Link>
              </Button>
            }
          />
        </div>
      </MoneyPageShell>
    )
  }

  const problem = loadProblem(group)
  if (problem) {
    return (
      <MoneyPageShell title={title} onClose={props.onClose} width="lg">
        <LoadProblem query={problem} />
      </MoneyPageShell>
    )
  }

  if (!group.data) {
    return (
      <MoneyPageShell title={title} onClose={props.onClose} width="lg">
        <div
          aria-busy="true"
          aria-label={t('common.loading')}
          className="flex flex-col items-center gap-6 p-6"
        >
          <Skeleton className="h-20 w-56" />
          <Skeleton className="h-12 w-full max-w-md" />
          <Skeleton className="h-40 w-full max-w-md" />
        </div>
      </MoneyPageShell>
    )
  }
  return <LoadedExpenseForm {...props} group={group.data} />
}

type Recurrence = RecurrenceValue | 'none'

/** The top level categories in `used`, the most used first. */
function usualFirst(used: readonly (string | null)[]): TopCategoryId[] {
  const counts = new Map<TopCategoryId, number>()
  for (const category of used) {
    const top = parentCategory(category)
    if (top !== 'other') counts.set(top, (counts.get(top) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}

/** "Not a refund, no notes, every month": one line, one capital. */
function sentence(parts: readonly string[]): string {
  const text = parts.map((part) => part.charAt(0).toLocaleLowerCase() + part.slice(1)).join(', ')
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}

function LoadedExpenseForm(props: ExpenseFormProps & { group: MoneyGroup }) {
  const { group } = props
  const template = props.mode === 'recurring' ? props.template : null
  // A repeating expense opens like an expense; only its schedule fields differ.
  const [templateShape] = useState(() => (template ? templateAsExpense(template) : null))
  const expense = props.mode === 'edit' ? props.expense : null
  const editing = expense ?? templateShape
  const me = useUserId()
  const timeZone = useTimeZone()
  const queryClient = useQueryClient()
  const formId = useId()
  const memberIds = group.members.map((m) => m.id)
  const myRole = group.members.find((m) => m.id === me)?.role
  const canAddPerson =
    !group.is_direct &&
    !!myRole &&
    can(myRole, 'placeholder.add', { membersCanInvite: group.members_can_invite })
  const people = usePeople()
  // Someone who has left the group can still be in an older expense, as payer or in the split.
  const formerMember = (id: string): MoneyMember => {
    const person = people.get(id)
    return {
      id,
      display_name: person?.display_name ?? t('expenses.form.formerMember'),
      avatar_path: person?.avatar_path ?? null,
      deleted_at: person?.deleted_at ?? null,
      role: 'member',
    }
  }

  const [amount, setAmount] = useState<number | null>(editing?.amount_cents ?? null)
  // Money fields with text that is not an amount: typed work, though there is no number yet.
  const [unread, setUnread] = useState(0)
  const [currency, setCurrency] = useState(editing?.currency ?? group.currency)
  const preset = props.mode === 'create' ? props.preset : undefined
  const [description, setDescription] = useState(
    editing?.description ?? (preset ? categoryLabel(preset) : ''),
  )
  // A new expense starts in the currency the viewer last used in this group. The route loader
  // prefetches it; until it is there the form starts in the group currency. It is applied only
  // while the form is untouched: once an amount, a description or a currency has been entered,
  // a late answer is ignored, so what someone typed never changes under them.
  const lastCurrency = useQuery({
    ...moneyQueries.lastCurrency(supabase, group.id, me),
    enabled: !editing,
  })
  const [currencyPicked, setCurrencyPicked] = useState(false)
  const [lastSettled, setLastSettled] = useState(!!editing)
  const untouched = amount === null && unread === 0 && description === '' && !currencyPicked
  if (!lastSettled && (lastCurrency.data !== undefined || !untouched)) {
    setLastSettled(true)
    if (untouched && lastCurrency.data) setCurrency(lastCurrency.data)
  }
  // Until someone picks a category, it follows the description: the group's own history
  // first, then core's word list ("Uber" is a taxi). Editing keeps what was saved.
  const [picked, setPicked] = useState<string | null>(editing?.category ?? preset ?? null)
  const [categoryTouched, setCategoryTouched] = useState(!!editing || !!preset)
  const categoryHistory = useQuery({
    ...categoryHistoryQueryOptions(supabase, group.id),
    enabled: !editing,
  })
  const usualCategories = useMemo(
    () => usualFirst((categoryHistory.data ?? []).map((row) => row.category)),
    [categoryHistory.data],
  )
  const suggestion = useMemo(
    () => (categoryTouched ? null : suggestCategory(description, categoryHistory.data ?? [])),
    [categoryTouched, description, categoryHistory.data],
  )
  const category = categoryTouched ? picked : (suggestion?.category ?? null)
  const pickCategory = (next: CategoryId | null) => {
    setCategoryTouched(true)
    setPicked(next)
  }
  const [payers, setPayers] = useState<PayersDraft>(() =>
    editing
      ? payersFromExpense(editing)
      : { mode: 'single', paidBy: memberIds.includes(me) ? me : (memberIds[0] ?? me) },
  )
  const [refund, setRefund] = useState(expense?.is_refund ?? false)
  // For a repeating expense, the date is when the next one goes in.
  const [spentAt, setSpentAt] = useState(
    expense?.spent_at ?? template?.next_run_on ?? todayIn(timeZone),
  )
  // A skip (or anything else) can move the next date while the form is open. Follow it until
  // the date is changed here, so other unsaved edits stay and saving never undoes the skip.
  const [dateTouched, setDateTouched] = useState(false)
  const [seenNext, setSeenNext] = useState(template?.next_run_on)
  if (template && template.next_run_on !== seenNext) {
    setSeenNext(template.next_run_on)
    if (!dateTouched) setSpentAt(template.next_run_on)
  }
  const [notes, setNotes] = useState(expense?.notes ?? template?.notes ?? '')
  // Files on the expense. Null while editing until the person changes them, so a save before
  // the stored list has loaded leaves it alone.
  const storedFiles = useQuery({
    ...attachmentQueries.list(supabase, expense?.id ?? ''),
    enabled: !!expense,
  })
  const [attachments, setAttachments] = useState<AttachmentDraft[] | null>(expense ? null : [])
  // Until the stored list is in, the files cannot be changed: an empty list would replace them.
  const filesReady = !expense || storedFiles.data !== undefined
  const fileDrafts = attachments ?? draftsFromStored(storedFiles.data ?? [])
  // Files uploaded for a save that has not gone through yet: reused on a retry, deleted if the
  // form closes without saving. A save still running when the form closes cleans up after itself.
  // After a save whose reply was lost they stay: that save may have kept them.
  const uploaded = useRef(new Map<string, string>())
  const closed = useRef(false)
  const saveRunning = useRef(false)
  const unconfirmed = useRef(false)
  const dropUploads = () => {
    if (unconfirmed.current) return
    const unused = [...uploaded.current.values()]
    uploaded.current.clear()
    if (unused.length > 0) void removeReceiptFiles(supabase, unused)
  }
  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
      if (!saveRunning.current) dropUploads()
    }
  }, [])
  const [recurrence, setRecurrence] = useState<Recurrence>(
    template?.recurrence ?? (preset ? 'monthly' : 'none'),
  )
  const [savedDraft] = useState<SplitDraft>(() =>
    editing ? draftFromExpense(editing, memberIds) : initialDraft(memberIds, group.default_split),
  )
  const [draft, setDraft] = useState<SplitDraft>(savedDraft)
  const [addingPerson, setAddingPerson] = useState(false)
  const [saveDefault, setSaveDefault] = useState(false)
  const [pickingCurrency, setPickingCurrency] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  // One id per new expense, sent with every try: a retry after a lost reply returns the expense
  // the first try saved instead of adding it twice.
  const [requestId] = useState(newRequestId)

  const total = effectiveAmount(draft, amount)
  const preview = previewSplit(draft, total)
  const payersCheck = checkDraftPayers(payers, total)
  const descriptionError =
    submitted && !description.trim() ? t('expenses.form.descriptionRequired') : undefined
  const amountError =
    submitted && total <= 0
      ? draft.mode === 'itemized'
        ? t('expenses.form.itemsRequired')
        : t('expenses.form.amountRequired')
      : undefined
  // An unchanged split is not resent, so the stored shares (former members' too) stay as they are.
  const keepSplit = !!editing && total === editing.amount_cents && sameSplit(draft, savedDraft)
  const formerInDraft = formerParticipants(
    draft,
    template ? openMemberIds(group.members) : memberIds,
  )
  const formerNames = joinNames(
    formerInDraft.map((id) => memberName(formerMember(id), group.members, me)),
    3,
  )
  const formerError =
    !keepSplit && formerInDraft.length > 0
      ? t('expenses.form.formerInSplit', { names: formerNames })
      : null
  // Someone who left still has money on this expense: only the details can change. A repeating
  // expense has not charged anyone yet, so it stays editable once they are taken out of it.
  const locked = !!expense && departedMembers(expense, memberIds).length > 0
  const today = todayIn(timeZone)
  const nextError =
    template && dateTouched && spentAt !== template.next_run_on && spentAt < today
      ? t('expenses.errors.invalid_next_run')
      : null
  const payersError = submitted && total > 0 && !locked ? payersErrorText(payersCheck) : null
  const splitError =
    submitted && total > 0 && !locked ? (splitErrorText(preview) ?? formerError) : null
  const splitMembers = [
    ...group.members,
    ...formerParticipants(savedDraft, memberIds).map(formerMember),
  ]
  const formerPayers = editing
    ? payerIds(payersFromExpense(editing)).filter((id) => !memberIds.includes(id))
    : []
  const payerMembers = [...group.members, ...formerPayers.map(formerMember)]
  const defaultSplit = defaultFromDraft(draft)
  const isDefault = matchesDefault(draft, group.default_split)
  const plainEqual = isEqualBetweenAll(draft, memberIds)
  const canSaveDefault =
    !template && !locked && !!defaultSplit && !isDefault && !(plainEqual && !group.default_split)

  // Someone the viewer blocked, on this expense with them: the server would refuse it, so say so
  // (by name, from the viewer's own block list) before the save instead of after.
  const myBlocks = useQuery(myBlocksQueryOptions(supabase, me))
  const [peopleBefore] = useState(() =>
    editing ? [...payerIds(payersFromExpense(editing)), ...draftPeople(savedDraft)] : null,
  )
  const blockedHere = locked
    ? []
    : blockedOnExpense(
        me,
        [...payerIds(payers), ...draftPeople(draft)],
        peopleBefore,
        new Set((myBlocks.data ?? []).map((b) => b.user_id)),
      )
  const blockNote =
    blockedHere.length > 0
      ? t('expenses.form.youBlocked', {
          names: joinNames(
            blockedHere.map((id) =>
              memberName(
                group.members.find((m) => m.id === id) ?? formerMember(id),
                group.members,
                me,
              ),
            ),
            3,
          ),
        })
      : null

  const [unreached, setUnreached] = useState(false)
  // The server refused these people together (a block between two of them; it never says who).
  // The message stays by the save button until the people or payers change.
  const [refused, setRefused] = useState<{
    message: string
    draft: SplitDraft
    payers: typeof payers
  } | null>(null)
  const peopleError =
    refused && refused.draft === draft && refused.payers === payers ? refused.message : null
  const failSave = (error: unknown) => {
    const network = isNetworkError(error)
    setUnreached(network)
    unconfirmed.current = network
    const code = errorCode(error)
    if (network) void queryClient.invalidateQueries({ queryKey: moneyKeys.group(group.id) })
    else if (code === 'blocked_person' || code === 'not_a_friend') {
      setRefused({ message: moneyErrorMessage(error), draft, payers })
    } else toast.error(moneyErrorMessage(error))
  }

  const saveTemplate = useMutation({
    onMutate: () => setUnreached(false),
    mutationFn: async (current: RecurringExpense) => {
      const payload: RecurringUpdate = {
        description: description.trim(),
        category,
        amount_cents: total,
        currency,
        ...payersPayload(payers, total),
        recurrence: recurrence === 'none' ? current.recurrence : recurrence,
        // Only a date that was changed here, so a skip made meanwhile is not undone.
        ...(dateTouched && spentAt !== current.next_run_on ? { next_run_on: spentAt } : {}),
        notes: notes.trim() || null,
      }
      // An unchanged split is not resent, so the details stay editable while it names someone
      // who left the group.
      if (keepSplit) return updateRecurring(supabase, current.id, payload)
      return updateRecurring(supabase, current.id, {
        ...payload,
        split_type: draft.mode,
        splits: splitsPayload(draft, total),
        ...(draft.mode === 'itemized' ? itemsPayload(draft) : {}),
      })
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: moneyKeys.recurring(group.id) })
      void queryClient.invalidateQueries({ queryKey: moneyKeys.recurringOne(saved.id) })
      void queryClient.invalidateQueries({ queryKey: moneyKeys.activity() })
      toast.success(t('expenses.recurring.savedToast', { description: saved.description }))
      guard.release()
      props.onDone(saved.id)
    },
    onError: failSave,
  })

  const save = useMutation({
    onMutate: () => {
      saveRunning.current = true
      setUnreached(false)
    },
    onSettled: () => {
      saveRunning.current = false
      if (closed.current) dropUploads()
    },
    mutationFn: async () => {
      const stored = expense ? (storedFiles.data ?? []) : []
      const filesChanged = !!attachments && attachmentsChanged(attachments, stored)
      let paths: string[] = []
      if (attachments && filesChanged) {
        try {
          paths = await uploadDrafts(supabase, group.id, attachments, uploaded.current)
        } catch {
          throw new Error('receipt_upload_failed')
        }
      }
      // A new expense takes its files in the same call; an edit sets them once the expense is
      // saved (ADR 21). Uploads the expense does not end up with are deleted.
      const withFiles = async (saved: Awaited<ReturnType<typeof createExpense>>) => {
        let kept = expense ? stored.map((a) => a.path) : paths
        if (filesChanged && expense) {
          try {
            await saveAttachments(supabase, saved.id, paths, stored)
            kept = paths
          } catch {
            toast.error(t('expenses.attachments.partial'))
          }
        }
        const unused = [...uploaded.current.values()].filter((p) => !kept.includes(p))
        uploaded.current.clear()
        void removeReceiptFiles(supabase, unused)
        return saved
      }
      const payload: ExpensePayload = {
        description: description.trim(),
        amount_cents: total,
        currency,
        ...payersPayload(payers, total),
        is_refund: refund,
        split_type: draft.mode,
        splits: splitsPayload(draft, total),
        ...(draft.mode === 'itemized' ? itemsPayload(draft) : {}),
        category,
        notes: notes.trim() || null,
        spent_at: spentAt,
      }
      if (expense && locked) {
        return withFiles(
          await updateExpense(supabase, expense.id, {
            description: payload.description,
            category: payload.category,
            notes: payload.notes,
            spent_at: payload.spent_at,
          }),
        )
      }
      if (expense) {
        if (!keepSplit) return withFiles(await updateExpense(supabase, expense.id, payload))
        const { splits: _splits, split_type: _type, ...details } = payload
        return withFiles(await updateExpense(supabase, expense.id, details))
      }
      const created: ExpensePayload = {
        ...payload,
        group_id: group.id,
        ...(props.mode === 'create' && props.eventId ? { event_id: props.eventId } : {}),
        ...(recurrence !== 'none' && !refund ? { recurrence } : {}),
        request_id: requestId,
      }
      return withFiles(
        paths.length > 0
          ? await createExpenseWithAttachments(supabase, created, paths)
          : await createExpense(supabase, { ...created, receipt_path: null }),
      )
    },
    onSuccess: async (saved) => {
      invalidateMoney(queryClient, group.id, saved.id)
      // Say what was saved and what it means for you, from what the server stored (a retry gets
      // the first try's expense back), never from the form. Your share comes from the stored
      // split; without it the toast gives the amount.
      if (editing) toast.success(t('expenses.updated', { description: saved.description }))
      else if (saved.is_refund) {
        toast.success(t('expenses.refund.savedToast', { description: saved.description }))
      } else {
        void queryClient
          .fetchQuery(moneyQueries.expense(supabase, saved.id))
          .then(
            (stored) => stored.expense_splits.find((s) => s.user_id === me)?.share_cents ?? 0,
            () => 0,
          )
          .then((mine) =>
            toast.success(
              mine > 0
                ? t('expenses.saved', {
                    description: saved.description,
                    share: formatMoney(mine, saved.currency),
                  })
                : t('expenses.savedNotIn', {
                    description: saved.description,
                    amount: formatMoney(saved.amount_cents, saved.currency),
                  }),
            ),
          )
      }
      if (saveDefault && canSaveDefault && defaultSplit) {
        try {
          await setDefaultSplit(supabase, group.id, plainEqual ? null : defaultSplit)
          void queryClient.invalidateQueries({ queryKey: moneyKeys.groupInfo(group.id) })
          toast.success(t('expenses.defaultSplit.saved'))
        } catch (error) {
          toast.error(moneyErrorMessage(error))
        }
      }
      guard.release()
      props.onDone(saved.id)
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'receipt_upload_failed') {
        setUnreached(false)
        toast.error(t('expenses.receiptUpload.failed'))
      } else {
        failSave(error)
      }
    },
  })

  const clearDefault = useMutation({
    mutationFn: () => setDefaultSplit(supabase, group.id, null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: moneyKeys.groupInfo(group.id) })
      toast.success(t('expenses.defaultSplit.cleared'))
    },
    onError: (error) => toast.error(moneyErrorMessage(error)),
  })

  // A scan only fills the form; the person still checks it and saves.
  const applyScan = ({ fill, photo }: ScanResult) => {
    if (fill.description !== undefined) setDescription(fill.description)
    if (fill.spentAt) setSpentAt(fill.spentAt)
    if (fill.currency) {
      setCurrencyPicked(true)
      setCurrency(fill.currency)
    }
    if (fill.amount !== undefined) setAmount(fill.amount)
    if (fill.draft) setDraft(fill.draft)
    if (photo && filesReady) setAttachments(addDrafts(fileDrafts, [photo]).drafts)
    if (fill.amount !== undefined || fill.draft) toast.success(t('expenses.scan.applied'))
  }

  const wide = useMediaQuery('(min-width: 64rem)')
  const quickSplit = (
    <QuickSplit
      members={group.members}
      viewerId={me}
      payers={payers}
      draft={draft}
      onPick={(nextPayers, nextDraft) => {
        setPayers(nextPayers)
        setDraft(nextDraft)
      }}
    />
  )

  // Offline, saving waits: the button is off and the entry stays in the form (and the tab asks
  // before closing). A save the network dropped leaves the form as typed, with a Try again.
  const online = useOnline()
  // What someone put in, not what the form filled in itself (a currency, a date, a split).
  const entry = JSON.stringify([
    amount,
    description.trim(),
    notes.trim(),
    attachments?.map((a) => a.key) ?? [],
    draft.items.map((item) => [item.name.trim(), item.amountCents]),
    [
      draft.taxCents,
      draft.tipCents,
      draft.discountCents,
      ...Object.values(draft.exact),
      ...Object.values(draft.adjust),
    ].filter((cents) => cents !== null),
    ...(editing ? [currency, category, payers, draft, refund, recurrence] : []),
    // The next date moves by itself after a skip, so only a date other than that one counts.
    editing && (template ? spentAt !== template.next_run_on : spentAt),
  ])
  const [blankEntry] = useState(entry)
  const guard = useDiscardGuard({
    dirty: entry !== blankEntry || unread > 0,
    title: editing ? t('expenses.form.discardChangesTitle') : t('expenses.form.discardTitle'),
    onClose: props.onClose,
  })
  const typed =
    !!editing || amount !== null || unread > 0 || description.trim() !== '' || notes.trim() !== ''
  useWarnBeforeUnload(unreached || (!online && typed))

  const onSubmit = (e?: FormEvent) => {
    e?.preventDefault()
    if (!online) return
    setSubmitted(true)
    // Text that is not an amount (a tax of "12,5" yen) would count as an empty field.
    if (focusUnread(document.getElementById(formId))) return
    if (!description.trim()) return
    if (!locked && (total <= 0 || !preview.ok || !payersCheck.ok || formerError)) return
    if (blockNote) return
    if (template) {
      if (!nextError) saveTemplate.mutate(template)
      return
    }
    save.mutate()
  }
  const saving = save.isPending || saveTemplate.isPending
  // While a save is out, and after one whose reply was lost, the draft is held as sent: a retry
  // repeats exactly that save (same request id), so nothing typed meanwhile could be dropped.
  const held = saving || unreached

  const notesField = (
    <Field label={t('expenses.fields.notes')} hint={t('common.optional')}>
      <TextArea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder={t('expenses.fields.notesPlaceholder')}
        maxLength={2000}
        rows={2}
      />
    </Field>
  )
  const repeats = !editing && !refund && recurrence !== 'none'
  const optionsSummary = sentence([
    refund ? t('expenses.form.options.refund') : t('expenses.form.options.noRefund'),
    notes.trim() ? t('expenses.form.options.notes') : t('expenses.form.options.noNotes'),
    ...(editing || refund
      ? []
      : [
          recurrence === 'none'
            ? t('expenses.form.options.once')
            : t(`expenses.recurrence.${recurrence}`),
        ]),
  ])

  return (
    <MoneyPageShell
      title={formTitle(props.mode)}
      onClose={guard.close}
      width="lg"
      aside={
        <span className="hidden max-w-[40%] items-center gap-1.5 truncate rounded-pill bg-sunken px-3 py-1.5 text-sm font-semibold sm:inline-flex">
          <span aria-hidden>{group.emoji ?? '🍽️'}</span>
          {groupTitle(group, me)}
        </span>
      }
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
          {submitted &&
          (descriptionError || amountError || payersError || splitError || nextError) ? (
            <p role="alert" className="text-sm font-medium text-tomato-ink sm:mr-auto">
              {descriptionError ?? amountError ?? payersError ?? splitError ?? nextError}
            </p>
          ) : (
            (blockNote ?? peopleError) && (
              <p role="alert" className="text-sm font-medium text-tomato-ink sm:mr-auto">
                {blockNote ?? peopleError}
              </p>
            )
          )}
          {/* After a lost reply the save button itself becomes Try again: one action, and the
              request id makes it safe to press. */}
          <OfflineSaveNote failed={unreached} />
          <Button
            type="submit"
            form={formId}
            size="lg"
            loading={saving}
            disabled={!online && !saving}
            className="w-full sm:w-auto"
          >
            {unreached
              ? t('common.retry')
              : editing
                ? t('expenses.form.saveChanges')
                : t('expenses.form.save')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={onSubmit}
        noValidate
        className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-8 px-4 py-6 md:px-8 md:py-8 lg:grid-cols-2 lg:grid-rows-[auto_1fr]"
      >
        <fieldset disabled={held} className="contents">
          <div className="flex flex-col gap-6 lg:col-start-1 lg:row-start-1">
            <div
              className={cn(
                'flex flex-col items-center gap-3 rounded-card bg-paper px-4 pt-6 pb-5 transition-colors',
                refund && 'bg-olive-soft/60',
              )}
            >
              {refund && (
                <span className="inline-flex items-center rounded-pill bg-olive px-3 py-1 text-xs font-bold text-on-olive">
                  {t('expenses.refund.badge')}
                </span>
              )}
              {locked ? (
                <>
                  <span className="w-full text-center text-[3.5rem] leading-none font-extrabold tracking-tight">
                    <Money cents={total} currency={currency} tone="neutral" split fit />
                  </span>
                  <p className="text-sm text-mute">{t('expenses.fields.amount')}</p>
                </>
              ) : draft.mode === 'itemized' ? (
                <>
                  <span className="w-full text-center text-[3.5rem] leading-none font-extrabold tracking-tight">
                    <Money cents={total} currency={currency} tone="neutral" split fit />
                  </span>
                  <p className="text-sm text-mute">{t('expenses.form.itemizedTotal')}</p>
                </>
              ) : (
                <Field
                  label={t('expenses.fields.amount')}
                  hideLabel
                  error={amountError}
                  className="w-full items-center"
                >
                  <UnreadCount value={setUnread}>
                    <MoneyInput
                      problemText={(problem, max) => amountProblem(problem, currency, max)}
                      locale={intlLocale()}
                      value={amount}
                      onValueChange={setAmount}
                      currency={currency}
                      onCurrencyPress={() => setPickingCurrency(true)}
                      currencyButtonLabel={`${t('expenses.fields.currency')}, ${currency}`}
                      autoFocus={!editing}
                      className="w-full"
                    />
                  </UnreadCount>
                </Field>
              )}
              {total > 0 && (
                <ConversionPreview
                  amountCents={total}
                  currency={currency}
                  groupCurrency={group.currency}
                  spentAt={spentAt}
                  savedRate={expense && expense.currency === currency ? expense.fx_rate : undefined}
                />
              )}
              {template && (
                // Up top, where the amount is changed: what a change here does and does not touch.
                <p className="flex max-w-sm items-start gap-2 text-sm text-plum-ink">
                  <Repeat aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={2.5} />
                  {t('expenses.recurring.futureOnly')}
                </p>
              )}
              {!locked && !template && (
                <ScanReceipt
                  currency={currency}
                  description={description}
                  draft={draft}
                  memberIds={memberIds}
                  timeZone={timeZone}
                  canAttach={filesReady && fileDrafts.length < MAX_ATTACHMENTS}
                  onApply={applyScan}
                />
              )}
            </div>

            <Field label={t('expenses.fields.description')} error={descriptionError}>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('expenses.fields.descriptionPlaceholder')}
                maxLength={120}
                autoComplete="off"
                className="text-lg font-semibold"
              />
            </Field>

            <CategoryPicker
              value={category}
              onChange={pickCategory}
              usual={usualCategories}
              suggested={!categoryTouched && category !== null}
            />

            <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-3 sm:gap-4">
              <Field
                label={refund ? t('expenses.payers.receivedBy') : t('expenses.fields.paidBy')}
                error={payersError ?? undefined}
              >
                <PayersField
                  members={payerMembers}
                  viewerId={me}
                  value={payers}
                  onChange={setPayers}
                  totalCents={total}
                  currency={currency}
                  locale={intlLocale()}
                  refund={refund}
                  disabled={locked}
                />
              </Field>
              <Field
                label={template ? t('expenses.recurring.nextLabel') : t('expenses.fields.date')}
                error={submitted && nextError ? nextError : undefined}
              >
                <Input
                  type="date"
                  value={spentAt}
                  min={template ? today : undefined}
                  onChange={(e) => {
                    if (!e.target.value) return
                    setDateTouched(true)
                    setSpentAt(e.target.value)
                  }}
                />
              </Field>
            </div>
            {/* On a phone the shortcuts sit right under "Paid by", above the fold; on a wide
              screen they join the split editor. */}
            {!locked && !wide && quickSplit}
            {props.mode === 'create' && props.eventId && (
              <p className="inline-flex items-center gap-2 text-sm font-medium text-plum-ink">
                <CalendarHeart aria-hidden className="size-4" />
                {t('expenses.form.eventLinked')}
              </p>
            )}
          </div>

          <section
            aria-labelledby={`${formId}-split`}
            className="flex flex-col gap-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-line lg:pl-10"
          >
            <h2 id={`${formId}-split`} className="font-display text-2xl leading-tight">
              {t('expenses.fields.splitBetween')}
            </h2>
            {editing?.split_type === 'itemized' && editing.expense_items.length === 0 && (
              <p className="text-sm text-mute">{t('expenses.form.itemizedEditNote')}</p>
            )}
            {locked && editing ? (
              <>
                <p role="note" className="text-sm font-medium text-saffron-ink">
                  {t('expenses.form.departedLocked')}
                </p>
                <ul aria-label={t('expenses.fields.splitBetween')} className="divide-y divide-line">
                  {editing.expense_splits.map((s) => {
                    const person =
                      splitMembers.find((m) => m.id === s.user_id) ?? formerMember(s.user_id)
                    return (
                      <li key={s.user_id} className="flex items-center gap-3 py-2">
                        <Avatar
                          name={person.display_name}
                          seed={person.id}
                          src={avatarSrc(person.avatar_path)}
                          size="sm"
                        />
                        <span className="min-w-0 flex-1 truncate font-semibold">
                          {person.id === me ? t('common.you') : person.display_name}
                        </span>
                        <Money cents={s.share_cents} currency={editing.currency} tone="neutral" />
                      </li>
                    )
                  })}
                </ul>
              </>
            ) : (
              <>
                {formerInDraft.length > 0 && (
                  <p className="text-sm text-mute">
                    {template
                      ? t('expenses.recurring.formerNote', { names: formerNames })
                      : t('expenses.form.formerNote', { names: formerNames })}
                  </p>
                )}
                {wide && group.members.length === 2 && (
                  <div className="flex flex-col gap-2 pb-2">
                    <h3 className="text-sm font-semibold text-mute">{t('expenses.quick.label')}</h3>
                    {quickSplit}
                  </div>
                )}
                <UnreadCount value={setUnread}>
                  <SplitEditor
                    members={splitMembers}
                    viewerId={me}
                    draft={draft}
                    onChange={setDraft}
                    amountCents={total}
                    currency={currency}
                    locale={intlLocale()}
                    onAddPerson={canAddPerson ? () => setAddingPerson(true) : undefined}
                    disabled={held}
                  />
                </UnreadCount>
                {canAddPerson && (
                  <AddPlaceholderSheet
                    group={group}
                    open={addingPerson}
                    onOpenChange={setAddingPerson}
                    onAdded={(id) =>
                      setDraft((d) =>
                        d.participants.includes(id)
                          ? d
                          : { ...d, participants: [...d.participants, id] },
                      )
                    }
                  />
                )}
                {group.default_split && isDefault ? (
                  <p className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-sunken px-3 py-2 text-sm text-mute">
                    <span>{t('expenses.defaultSplit.active')}</span>
                    <span className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={clearDefault.isPending}
                        onClick={() => clearDefault.mutate()}
                      >
                        {t('expenses.defaultSplit.clear')}
                      </Button>
                      <Help topic="defaultSplit" />
                    </span>
                  </p>
                ) : canSaveDefault ? (
                  <div className="flex items-center justify-between gap-3">
                    <Checkbox
                      label={t('expenses.defaultSplit.save')}
                      checked={saveDefault}
                      onCheckedChange={(v) => setSaveDefault(v === true)}
                    />
                    <Help topic="defaultSplit" />
                  </div>
                ) : null}
              </>
            )}
          </section>

          <div className="flex flex-col gap-6 lg:col-start-1 lg:row-start-2">
            {template ? (
              <>
                {notesField}
                <Field
                  label={t('expenses.fields.recurring')}
                  aside={<Help topic="recurringEdit" />}
                >
                  <Select
                    value={recurrence}
                    onValueChange={(v) => setRecurrence(v as Recurrence)}
                    options={RECURRENCES.map((r) => ({
                      value: r,
                      label: t(`expenses.recurrence.${r}`),
                    }))}
                  />
                </Field>
                {props.mode === 'recurring' && props.actions}
              </>
            ) : (
              <>
                <AttachmentsField
                  value={fileDrafts}
                  onChange={setAttachments}
                  status={filesReady ? 'ready' : storedFiles.isError ? 'failed' : 'loading'}
                  onRetry={() => void storedFiles.refetch()}
                  retrying={storedFiles.isFetching}
                />
                <MoreOptions
                  label={t('common.moreOptions')}
                  summary={optionsSummary}
                  open={refund || notes.trim() !== '' || repeats}
                >
                  <div className="flex items-start justify-between gap-3">
                    <Switch
                      label={t('expenses.refund.label')}
                      description={t('expenses.refund.hint')}
                      checked={refund}
                      onCheckedChange={setRefund}
                      disabled={locked}
                      className="flex-1"
                    />
                    <Help topic="refunds" className="mt-0.5" />
                  </div>
                  {notesField}
                  {!editing && !refund && (
                    <Field
                      label={t('expenses.fields.recurring')}
                      hint={
                        recurrence !== 'none'
                          ? `${t('expenses.recurring.hint')} ${t('expenses.recurring.firstOn', {
                              date: formatDate(nextOccurrence(spentAt, recurrence), {
                                timeZone: 'UTC',
                                style: 'weekday',
                              }),
                            })}`
                          : undefined
                      }
                      aside={<Help topic="recurring" />}
                    >
                      <Select
                        value={recurrence}
                        onValueChange={(v) => setRecurrence(v as Recurrence)}
                        options={(['none', ...RECURRENCES] as const).map((r) => ({
                          value: r,
                          label: t(`expenses.recurrence.${r}`),
                        }))}
                      />
                    </Field>
                  )}
                </MoreOptions>
              </>
            )}
          </div>
        </fieldset>
      </form>
      <CurrencyPicker
        open={pickingCurrency}
        onOpenChange={setPickingCurrency}
        value={currency}
        groupCurrency={group.currency}
        spentAt={spentAt}
        onSelect={(next) => {
          setCurrencyPicked(true)
          setCurrency(next)
        }}
      />
      {guard.dialog}
    </MoneyPageShell>
  )
}
