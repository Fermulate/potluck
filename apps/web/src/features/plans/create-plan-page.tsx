import { avatarSrc } from '@/lib/queries'
import { createPlanEvent, planQueries, plansKeys, type PlanMember } from '@potluck/api'
import { dayKey, eventCreateSchema, SLOT_SIZES } from '@potluck/core'
import { formatDate, hasMessage, t } from '@potluck/i18n'
import {
  Avatar,
  Button,
  Card,
  Checkbox,
  Chip,
  cn,
  EmptyState,
  Field,
  Input,
  MoreOptions,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  TextArea,
  toast,
} from '@potluck/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { fromZonedTime } from 'date-fns-tz'
import { Minus, Plus } from 'lucide-react'
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { supabase } from '@/lib/supabase'
import { Help } from '@/features/help/help'
import { BackToPlans } from './back-link'
import { lastGroup } from '@/lib/last-group'
import { timeZoneCity } from '@/lib/locale'
import { newRequestId } from '@/lib/request-id'
import { planErrorMessage } from './format'
import { useDiscardGuard } from '@/features/shell/use-discard-guard'
import { LoadProblem } from '@/features/shell/load-problem'
import { loadProblem } from '@/features/shell/load-state'
import { useViewer, useViewerProfile } from './viewer'
import { addDays, durationOptions, type PollWindow } from './window'
import { WindowFields } from './window-fields'

const EMOJIS = ['🍽️', '🍕', '🌮', '🍜', '🥾', '🎲', '🎬', '🏖️', '🎉', '☕']
const DEFAULT_SLOT = '30'
const DEFAULT_MIN = 2

/** The last user-perceived character typed, so a multi code point emoji stays whole. */
const lastGrapheme = (value: string) =>
  [...new Intl.Segmenter().segment(value)].at(-1)?.segment ?? ''

type FormField =
  | 'group_id'
  | 'title'
  | 'window_start'
  | 'window_end'
  | 'day_end_minute'
  | 'duration_minutes'
  | 'min_attendees'
  | 'rsvp_deadline'
  | 'form'

function issueText(code: string): string {
  const key = `errors.validation.${code}`
  if (hasMessage(key)) return (t as (k: string) => string)(key)
  return t('errors.validation.required')
}

export interface CreatePlanPageProps {
  groupId?: string
}

export function CreatePlanPage({ groupId: initialGroup }: CreatePlanPageProps) {
  const viewer = useViewer()
  const profile = useViewerProfile()
  const groups = useQuery(planQueries.groups(supabase))
  const [groupId, setGroupId] = useState<string | undefined>(initialGroup)
  // From a group, that one; from anywhere else, the one last opened here, if it still takes plans.
  const [last] = useState(() => lastGroup(viewer.userId))
  const effectiveGroup =
    groupId ?? (groups.data?.find((g) => g.id === last) ?? groups.data?.[0])?.id

  const problem = loadProblem(groups, profile)
  if (problem) {
    return (
      <Page>
        <LoadProblem query={problem} />
      </Page>
    )
  }

  if (groups.isPending || profile.isPending) {
    return (
      <Page>
        <div aria-busy className="flex flex-col gap-4">
          <Skeleton className="h-48" />
          <Skeleton className="h-64" />
        </div>
      </Page>
    )
  }

  if (!groups.data?.length || !effectiveGroup) {
    return (
      <Page>
        <EmptyState
          title={t('empty.groups.title')}
          description={t('events.create.noGroups')}
          action={
            <Button asChild>
              <Link to="/groups" search={{ new: true }}>
                {t('empty.groups.action')}
              </Link>
            </Button>
          }
        />
      </Page>
    )
  }

  return (
    <Page>
      <PlanForm
        groups={groups.data.map((g) => ({ id: g.id, name: g.name, emoji: g.emoji }))}
        groupId={effectiveGroup}
        onGroupChange={setGroupId}
        timeZone={viewer.timeZone}
        viewerId={viewer.userId}
      />
    </Page>
  )
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-4 pb-28 lg:max-w-5xl lg:px-8 lg:pb-12">
      <PageHeader
        size="compact"
        leading={<BackToPlans label={t('events.back')} />}
        title={<span className="flourish">{t('events.create.title')}</span>}
        subtitle={t('events.create.subtitle')}
        actions={<Help topic="startPoll" className="mr-2" />}
      />
      <div className="mt-6">{children}</div>
    </div>
  )
}

interface PlanFormProps {
  groups: { id: string; name: string; emoji: string | null }[]
  groupId: string
  onGroupChange: (id: string) => void
  timeZone: string
  viewerId: string
}

export function PlanForm({ groups, groupId, onGroupChange, timeZone, viewerId }: PlanFormProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [today] = useState(() => dayKey(Date.now(), timeZone))
  const members = useQuery(planQueries.members(supabase, groupId))

  const [title, setTitle] = useState('')
  const [emoji, setEmoji] = useState(EMOJIS[0]!)
  const [location, setLocation] = useState('')
  const [description, setDescription] = useState('')
  const [pollWindow, setPollWindow] = useState<PollWindow>(() => ({
    windowStart: addDays(today, 1),
    windowEnd: addDays(today, 7),
    dayStartMinute: 600,
    dayEndMinute: 1320,
  }))
  const [slot, setSlot] = useState<'15' | '30' | '60'>(DEFAULT_SLOT)
  const [duration, setDuration] = useState(120)
  const [minAttendees, setMinAttendees] = useState(DEFAULT_MIN)
  const [deadline, setDeadline] = useState('')
  // Members to ask, per group; undefined means "everyone" (the default).
  const [picked, setPicked] = useState<Record<string, Set<string>>>({})
  const [errors, setErrors] = useState<Partial<Record<FormField, string>>>({})
  const [submitting, setSubmitting] = useState(false)
  // The same plan sent again (its reply was lost) keeps its id, so it is made only once.
  const sent = useRef<{ draft: string; id: string } | null>(null)

  const others = useMemo(
    () => (members.data ?? []).filter((m) => m.userId !== viewerId && !m.deleted),
    [members.data, viewerId],
  )
  const selected = picked[groupId] ?? new Set(others.map((m) => m.userId))
  const setSelected = (next: Set<string>) => setPicked((p) => ({ ...p, [groupId]: next }))

  // The plan form has no close button: back and links elsewhere are the ways out.
  const guard = useDiscardGuard({
    dirty:
      !EMOJIS.includes(emoji) ||
      [title, location, description, deadline].some((text) => text.trim() !== ''),
    title: t('events.create.discardTitle'),
    onClose: () => void navigate({ to: '/plans' }),
  })

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!members.isSuccess) return
    const parsed = eventCreateSchema.safeParse({
      group_id: groupId,
      title,
      emoji,
      location,
      description,
      window_start: pollWindow.windowStart,
      window_end: pollWindow.windowEnd,
      day_start_minute: pollWindow.dayStartMinute,
      day_end_minute: pollWindow.dayEndMinute,
      slot_minutes: Number(slot),
      duration_minutes: duration,
      min_attendees: minAttendees,
      rsvp_deadline: deadline ? fromZonedTime(deadline, timeZone).toISOString() : null,
    })
    if (!parsed.success) {
      const next: Partial<Record<FormField, string>> = {}
      for (const issue of parsed.error.issues) {
        const field = (issue.path[0] as FormField | undefined) ?? 'form'
        if (next[field]) continue
        const code = issue.code === 'custom' ? issue.message : 'required'
        next[field] = issueText(field === 'title' && issue.code === 'too_big' ? 'tooLong' : code)
      }
      setErrors(next)
      const first = Object.keys(next)[0]
      document.getElementById(`plan-${first}`)?.focus()
      return
    }
    setErrors({})
    setSubmitting(true)
    try {
      const input = { ...parsed.data, timezone: timeZone }
      const ask = [...selected].filter((id) => others.some((m) => m.userId === id))
      const draft = JSON.stringify([input, ask])
      if (sent.current?.draft !== draft) sent.current = { draft, id: newRequestId() }
      const event = await createPlanEvent(supabase, { ...input, id: sent.current.id }, ask)
      void queryClient.invalidateQueries({ queryKey: plansKeys.timelineAll() })
      void queryClient.invalidateQueries({ queryKey: plansKeys.groupEvents(groupId) })
      toast.success(t('events.create.created'))
      guard.release()
      await navigate({ to: '/plans/$eventId', params: { eventId: event.id } })
    } catch (error) {
      setErrors({ form: planErrorMessage(error) })
      setSubmitting(false)
    }
  }

  return (
    // Desktop: what and who on the left; when on the right with the submit under it.
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start"
    >
      <Section title={t('events.create.sectionWhat')} className="lg:col-start-1 lg:row-start-1">
        {groups.length === 1 ? (
          <p className="-mt-2 flex items-center gap-2 font-semibold">
            {groups[0]!.emoji && <span aria-hidden>{groups[0]!.emoji}</span>}
            <span className="min-w-0 wrap-anywhere">
              {t('events.create.forGroup', { group: groups[0]!.name })}
            </span>
          </p>
        ) : (
          <Field label={t('events.create.groupLabel')} error={errors.group_id}>
            <Select
              value={groupId}
              onValueChange={onGroupChange}
              placeholder={t('events.create.groupPlaceholder')}
              options={groups.map((g) => ({
                value: g.id,
                label: g.name,
                icon: g.emoji ? <span>{g.emoji}</span> : undefined,
              }))}
            />
          </Field>
        )}
        <Field label={t('events.create.titleLabel')} error={errors.title} id="plan-title">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('events.create.titlePlaceholder')}
            maxLength={120}
            autoFocus
          />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">{t('events.create.emojiLabel')}</legend>
          <div className="flex flex-wrap gap-1.5">
            {EMOJIS.map((e) => (
              <Chip
                key={e}
                selected={emoji === e}
                onClick={() => setEmoji(e)}
                className="size-11 justify-center px-0 text-xl"
                aria-label={e}
              >
                {e}
              </Chip>
            ))}
            <Input
              aria-label={t('events.create.emojiCustom')}
              placeholder={t('events.create.emojiCustom')}
              value={EMOJIS.includes(emoji) ? '' : emoji}
              onChange={(e) => setEmoji(lastGrapheme(e.target.value) || EMOJIS[0]!)}
              className="h-11 w-28"
            />
          </div>
        </fieldset>
        <Field label={t('events.create.locationLabel')} hint={t('common.optional')}>
          <Input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder={t('events.create.locationPlaceholder')}
            maxLength={200}
          />
        </Field>
        <Field label={t('events.create.descriptionLabel')} hint={t('common.optional')}>
          <TextArea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('events.create.descriptionPlaceholder')}
            rows={3}
            maxLength={2000}
          />
        </Field>
      </Section>

      <Section
        title={t('events.create.sectionWhen')}
        className="lg:col-start-2 lg:row-start-1 lg:self-stretch"
        aside={
          <span className="text-xs text-mute">
            {t('events.create.timezoneNote', { zone: timeZoneCity(timeZone) })}
          </span>
        }
      >
        <WindowFields
          value={pollWindow}
          onChange={setPollWindow}
          today={today}
          errors={errors}
          idPrefix="plan"
        />
        <Field
          label={t('events.create.durationLabel')}
          error={errors.duration_minutes}
          id="plan-duration_minutes"
        >
          <Select
            value={String(duration)}
            onValueChange={(v) => setDuration(Number(v))}
            options={durationOptions()}
          />
        </Field>
        <MoreOptions
          label={t('common.moreOptions')}
          summary={t('events.create.options', {
            count: Number(slot),
            people: t('events.minPeople', { count: minAttendees }).toLowerCase(),
            deadline: deadline
              ? t('events.create.deadlineBy', {
                  date: formatDate(fromZonedTime(deadline, timeZone), {
                    timeZone,
                    style: 'weekday',
                  }),
                })
              : t('events.create.deadlineNone'),
          })}
          open={
            slot !== DEFAULT_SLOT ||
            minAttendees !== DEFAULT_MIN ||
            deadline !== '' ||
            !!(errors.min_attendees || errors.rsvp_deadline)
          }
        >
          <div className="flex flex-col gap-2">
            <span className="text-sm font-semibold">{t('events.create.slotLabel')}</span>
            <SegmentedControl<'15' | '30' | '60'>
              label={t('events.create.slotLabel')}
              block
              size="sm"
              value={slot}
              onValueChange={setSlot}
              options={SLOT_SIZES.map((s) => ({
                value: String(s) as '15' | '30' | '60',
                label: t('events.create.slotOption', { count: s }),
              }))}
            />
          </div>
          <Field
            label={t('events.create.minAttendeesLabel')}
            hint={t('events.create.minAttendeesHint')}
            error={errors.min_attendees}
          >
            <div className="flex h-12 items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="size-11 px-0"
                aria-label={t('events.create.fewer')}
                onClick={() => setMinAttendees((n) => Math.max(1, n - 1))}
              >
                <Minus aria-hidden className="size-4" />
              </Button>
              <output
                aria-live="polite"
                className="w-10 text-center tabular text-xl font-extrabold"
              >
                {minAttendees}
              </output>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="size-11 px-0"
                aria-label={t('events.create.more')}
                onClick={() => setMinAttendees((n) => Math.min(1000, n + 1))}
              >
                <Plus aria-hidden className="size-4" />
              </Button>
            </div>
          </Field>
          <Field
            label={t('events.create.deadlineLabel')}
            hint={t('events.create.deadlineHint')}
            error={errors.rsvp_deadline}
          >
            <Input
              type="datetime-local"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
            />
          </Field>
        </MoreOptions>
      </Section>

      <Section
        title={t('events.create.sectionWho')}
        className="lg:col-start-1 lg:row-start-2"
        aside={
          others.length > 0 && (
            <span className="tabular text-xs font-semibold text-mute">
              {t('events.create.selectedCount', { count: selected.size, total: others.length })}
            </span>
          )
        }
      >
        <p className="-mt-1 text-sm text-mute">
          {t('events.create.whoLabel')} {t('events.create.whoHint')}
        </p>
        {members.isPending ? (
          <Skeleton className="h-32" />
        ) : members.isError ? (
          <p role="alert" className="text-sm font-semibold text-tomato-ink">
            {planErrorMessage(members.error)}
          </p>
        ) : (
          <WhoList members={others} selected={selected} onChange={setSelected} />
        )}
      </Section>

      <div className="flex flex-col gap-6 lg:col-start-2 lg:row-start-2">
        {errors.form && (
          <p
            role="alert"
            className="rounded-[0.875rem] bg-tomato-soft px-4 py-3 text-sm text-tomato-ink"
          >
            {errors.form}
          </p>
        )}

        <p className="text-sm text-mute">{t('events.create.fixedNote')}</p>
        <Button type="submit" size="lg" block loading={submitting} disabled={!members.isSuccess}>
          {t('events.create.submit')}
        </Button>
      </div>
      {guard.dialog}
    </form>
  )
}

function WhoList({
  members,
  selected,
  onChange,
}: {
  members: PlanMember[]
  selected: Set<string>
  onChange: (next: Set<string>) => void
}) {
  const all = members.length > 0 && selected.size === members.length
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Chip selected={all} onClick={() => onChange(new Set(members.map((m) => m.userId)))}>
          {t('events.create.everyone')}
        </Chip>
        <Chip selected={selected.size === 0} onClick={() => onChange(new Set())}>
          {t('events.create.nobody')}
        </Chip>
      </div>
      <ul className="grid gap-1 sm:grid-cols-2">
        {members.map((m) => {
          const id = `who-${m.userId}`
          const checked = selected.has(m.userId)
          return (
            <li key={m.userId}>
              <label
                htmlFor={id}
                className="flex cursor-pointer items-center gap-3 rounded-[0.875rem] px-2 py-2 hover:bg-sunken"
              >
                <Checkbox
                  id={id}
                  aria-label={m.displayName}
                  checked={checked}
                  onCheckedChange={(v) => {
                    const next = new Set(selected)
                    if (v) next.add(m.userId)
                    else next.delete(m.userId)
                    onChange(next)
                  }}
                />
                <Avatar
                  name={m.displayName}
                  seed={m.userId}
                  src={avatarSrc(m.avatarPath)}
                  size="sm"
                />
                <span className="truncate text-[0.9375rem] font-medium">{m.displayName}</span>
              </label>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Section({
  title,
  aside,
  className,
  children,
}: {
  title: string
  aside?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <Card padding="roomy" className={cn('flex flex-col gap-5', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl font-bold tracking-tight">{title}</h2>
        {aside}
      </div>
      {children}
    </Card>
  )
}
