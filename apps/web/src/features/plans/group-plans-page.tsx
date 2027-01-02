import { dayKey } from '@potluck/core'
import { planQueries, plansKeys } from '@potluck/api'
import { t } from '@potluck/i18n'
import { Button, Card, EmptyState, Skeleton } from '@potluck/ui'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useMemo } from 'react'
import { useMoneyGroup } from '@/features/expenses/money-data'
import { useBatchedInvalidate, useRealtime } from '@/lib/realtime'
import { supabase } from '@/lib/supabase'
import { Appear } from '@/features/timeline/appear'
import { DayTimeline } from '@/features/timeline/day-timeline'
import { groupByDay } from '@/features/timeline/days'
import { PlanRow } from '@/features/timeline/plan-row'
import {
  fromEvent,
  fromTimeline,
  newestFirst,
  type PlanRowData,
} from '@/features/timeline/plan-row-data'
import { PollCards } from './poll-cards'
import { GroupSavings, StartGroupSavings } from '@/features/savings/group-savings'
import { SavingsLoadFailed } from '@/features/savings/plan-savings'
import { useGroupSavings } from '@/features/savings/use-savings'
import { LoadProblem } from '@/features/shell/load-problem'
import { loadProblem } from '@/features/shell/load-state'
import { useNow } from './use-now'
import { useTimelineRange } from './use-range'
import { useViewer } from './viewer'

/** Keeps a group's event list fresh while the tab is open. */
function useGroupEventsRealtime(groupId: string) {
  const bump = useBatchedInvalidate()
  useRealtime(
    `group-plans:${groupId}`,
    [{ table: 'events', filter: `group_id=eq.${groupId}` }],
    () => bump(plansKeys.groupEvents(groupId), plansKeys.timelineAll(), plansKeys.past()),
  )
}

/** The Plans tab inside a group: open polls, the group's calendar, and past plans. */
export function GroupPlansPage({ groupId }: { groupId: string }) {
  const { timeZone } = useViewer()
  const now = useNow()
  const range = useTimelineRange()
  const events = useQuery(planQueries.groupEvents(supabase, groupId))
  const timeline = useQuery(planQueries.timeline(supabase, range))
  const goals = useGroupSavings(groupId)
  useGroupEventsRealtime(groupId)
  // An archived group is read only: no new plans, and its note says why.
  const archived = !!useMoneyGroup(groupId).data?.archived_at

  const mine = useMemo(
    () => new Map((timeline.data ?? []).map((item) => [item.event_id, fromTimeline(item)])),
    [timeline.data],
  )
  const rows: PlanRowData[] = useMemo(
    () => (events.data ?? []).map((e) => mine.get(e.id) ?? fromEvent(e)),
    [events.data, mine],
  )

  const polls = rows.filter((r) => r.status === 'polling')
  const needsTimes = polls.filter((r) => r.needsTimes)
  const otherPolls = polls.filter((r) => !r.needsTimes)
  const upcoming = rows
    .filter((r) => r.status === 'scheduled' && r.endsAt && Date.parse(r.endsAt) >= now)
    .sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!))
  const past = rows
    .filter(
      (r) =>
        r.status === 'done' ||
        r.status === 'cancelled' ||
        (r.status === 'scheduled' && r.endsAt && Date.parse(r.endsAt) < now),
    )
    .sort(newestFirst)
    .slice(0, 10)
  const days = groupByDay(upcoming, (r) => r.startsAt!, { timeZone, now })
  const todayKey = dayKey(now, timeZone)

  const planButton = archived ? null : (
    <Button asChild size="sm" leadingIcon={<Plus aria-hidden />}>
      <Link to="/new/plan" search={{ groupId }}>
        {t('events.new')}
      </Link>
    </Button>
  )

  const problem = loadProblem(events)
  if (problem) return <LoadProblem query={problem} />

  if (events.isPending) {
    return (
      <div aria-busy className="flex flex-col gap-4 py-6">
        <Skeleton shape="line" className="w-32" />
        <Skeleton className="h-36" />
        <Skeleton className="h-20" />
      </div>
    )
  }

  // Savings goals, or one quiet way to start the first.
  const savings = goals.data ? (
    <GroupSavings groupId={groupId} goals={goals.data} readOnly={archived} />
  ) : goals.isError ? (
    <SavingsLoadFailed onRetry={() => void goals.refetch()} />
  ) : null
  const startSavings = archived ? null : <StartGroupSavings groupId={groupId} goals={goals.data} />

  if (rows.length === 0) {
    return (
      <div className="flex flex-col py-6">
        {savings}
        <EmptyState
          className="py-6"
          title={t('events.emptyGroup.title')}
          description={archived ? t('events.errors.group_archived') : t('events.emptyGroup.body')}
          illustration={<span className="text-6xl">🗓️</span>}
          action={planButton}
        />
        {startSavings}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-10 py-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-2xl font-bold tracking-tight">{t('events.title')}</h2>
        {planButton}
      </div>
      {archived && (
        <p role="note" className="-mt-6 rounded-card bg-sunken px-4 py-3 text-sm text-mute">
          {t('events.errors.group_archived')}
        </p>
      )}

      {polls.length > 0 && (
        <Appear as="section" className="flex flex-col gap-3">
          <h3 className="px-1 text-lg font-bold">{t('events.sections.groupPolls')}</h3>
          {needsTimes.length > 0 && <PollCards plans={needsTimes} showGroup={false} />}
          {otherPolls.length > 0 && (
            <Card padding="none" className="divide-y divide-line overflow-hidden">
              {otherPolls.map((plan) => (
                <PlanRow key={plan.id} plan={plan} timeZone={timeZone} showGroup={false} />
              ))}
            </Card>
          )}
        </Appear>
      )}

      <section className="flex flex-col gap-3">
        <h3 className="px-1 text-lg font-bold">{t('events.sections.groupTimeline')}</h3>
        {days.length > 0 ? (
          <DayTimeline
            groups={days}
            timeZone={timeZone}
            todayKey={todayKey}
            showGroup={false}
            startIndex={1}
          />
        ) : (
          <p className="flourish text-xl text-mute">{t('timeline.empty.body')}</p>
        )}
      </section>

      {savings}

      {past.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="px-1 text-lg font-bold">{t('events.sections.past')}</h3>
          <Card padding="none" className="divide-y divide-line overflow-hidden">
            {past.map((plan) => (
              <PlanRow key={plan.id} plan={plan} timeZone={timeZone} showGroup={false} />
            ))}
          </Card>
        </section>
      )}

      {startSavings}
    </div>
  )
}
