import { avatarSrc } from '@/lib/queries'
import { dayKey } from '@potluck/core'
import { activityInfiniteQueryOptions, moneyKeys } from '@potluck/api'
import { formatTime, t } from '@potluck/i18n'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  cn,
  usePrefersReducedMotion,
} from '@potluck/ui'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Plus, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useMemo } from 'react'
import { useUserId } from '@/lib/auth'
import { supabase } from '@/lib/supabase'
import { dayLabel, groupByDay } from '@/features/expenses/format'
import { useNameOf, usePeople, useTimeZone } from '@/features/expenses/money-data'
import { useMyGroups, useMyGroupsRealtime } from '@/features/groups/use-groups'
import { groupTitle } from '@/features/expenses/format'
import { LoadProblem } from '@/features/shell/load-problem'
import { loadProblem } from '@/features/shell/load-state'
import { describeActivity, type ActivityView } from './describe-activity'

const toneClass: Record<ActivityView['tone'], string> = {
  neutral: 'bg-sunken',
  olive: 'bg-olive-soft',
  plum: 'bg-plum-soft',
  saffron: 'bg-saffron-soft',
  tomato: 'bg-tomato-soft',
}

const ACTIVITY_TABLES = [{ table: 'activity', event: 'INSERT' as const }]
const activityKeys = () => [moneyKeys.activity()]

function useActivityRealtime() {
  useMyGroupsRealtime('activity-feed', ACTIVITY_TABLES, activityKeys)
}

/**
 * Everything that happened across the viewer's groups, newest first, grouped by day. With
 * `groupId`, only that group; with `person`, only what involves both the viewer and that friend.
 */
export function ActivityFeed({ groupId, person }: { groupId?: string; person?: string } = {}) {
  useActivityRealtime()
  const me = useUserId()
  const people = usePeople()
  const nameOf = useNameOf(groupId)
  const timeZone = useTimeZone()
  const reduced = usePrefersReducedMotion()
  const groups = useMyGroups()
  const feed = useInfiniteQuery(
    activityInfiniteQueryOptions(supabase, { groupId, friendId: person }),
  )
  const filterGroup = groupId ? groups.data?.find((g) => g.id === groupId) : undefined
  const filterLabel = groupId
    ? filterGroup
      ? t('activityFilter.group', { group: groupTitle(filterGroup, me) })
      : null
    : person
      ? t('activityFilter.person', { name: nameOf(person) })
      : null

  const sections = useMemo(() => {
    // The hidden 1:1 groups are an implementation detail: opening one (the group and its two
    // members joining) is not news. Anything later, like someone leaving, still is.
    const all = feed.data?.pages.flat() ?? []
    // Starting a group also adds its creator as a member, in the same transaction (so at the
    // same time, by the same person): "You started Book club" already says it.
    const started = new Set(
      all
        .filter((item) => item.verb === 'group.created')
        .map((item) => `${item.group_id}|${item.actor_id}|${item.created_at}`),
    )
    const items = all.filter(
      (item) =>
        !(
          item.group?.is_direct &&
          (item.verb === 'group.created' || item.verb === 'member.joined')
        ) &&
        !(
          item.verb === 'member.joined' &&
          started.has(`${item.group_id}|${item.actor_id}|${item.created_at}`)
        ),
    )
    return groupByDay(items, (item) => dayKey(item.created_at, timeZone))
  }, [feed.data, timeZone])
  const groupById = useMemo(() => new Map((groups.data ?? []).map((g) => [g.id, g])), [groups.data])
  const problem = loadProblem(feed)
  /** A 1:1 tab goes by the friend, never by its stored name. */
  const groupName = (group: (typeof sections)[number]['items'][number]['group']) => {
    if (!group) return ''
    const full = groupById.get(group.id)
    if (full) return groupTitle(full, me)
    return group.is_direct ? t('people.friendPage.oneOnOne') : group.name
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-32 lg:px-8 lg:pt-10 lg:pb-12">
      <PageHeader title={t('activity.title')} />
      {(groupId || person) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {filterLabel && (
            <span className="inline-flex h-9 items-center rounded-pill bg-ink px-3.5 text-sm font-medium text-paper">
              {filterLabel}
            </span>
          )}
          <Link
            to="/activity"
            className="inline-flex h-9 items-center gap-1.5 rounded-pill border border-line-strong bg-card px-3.5 text-sm font-medium hover:border-ink/40"
          >
            <X aria-hidden className="size-4" />
            {t('activityFilter.clear')}
          </Link>
        </div>
      )}
      {problem ? (
        <LoadProblem query={problem} />
      ) : feed.isPending ? (
        <div
          aria-busy="true"
          aria-label={t('activity.loading')}
          className="mt-4 flex flex-col gap-3"
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton shape="circle" className="size-10" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton shape="line" className="w-3/4" />
                <Skeleton shape="line" className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : sections.length === 0 ? (
        <EmptyState
          illustration="🕯️"
          title={t('empty.activity.title')}
          description={t('empty.activity.body')}
          action={
            <Button asChild leadingIcon={<Plus />}>
              <Link to="/new/expense">{t('empty.activity.action')}</Link>
            </Button>
          }
        />
      ) : (
        <div className="mt-4 flex flex-col gap-6">
          {sections.map((section) => (
            <section key={section.day} aria-labelledby={`activity-${section.day}`}>
              <h2
                id={`activity-${section.day}`}
                className="mb-2 px-1 text-sm font-bold tracking-tight text-mute"
              >
                {dayLabel(section.day, timeZone)}
              </h2>
              <Card padding="none" className="overflow-hidden">
                <ul className="divide-y divide-line">
                  {section.items.map((item, i) => {
                    const where = groupName(item.group)
                    const view = describeActivity(item, {
                      viewerId: me,
                      timeZone,
                      nameOf,
                      groupName: where,
                    })
                    const actor = item.actor_id ? people.get(item.actor_id) : undefined
                    const body = (
                      <>
                        <span className="relative shrink-0">
                          <Avatar
                            name={actor?.display_name ?? item.actor?.display_name ?? '?'}
                            seed={item.actor_id ?? item.id}
                            src={avatarSrc(actor?.avatar_path ?? item.actor?.avatar_path)}
                            size="md"
                          />
                          <span
                            aria-hidden
                            className={cn(
                              'absolute -right-2 -bottom-2 grid size-5 place-items-center rounded-full text-[0.6875rem] leading-none ring-2 ring-card',
                              toneClass[view.tone],
                            )}
                          >
                            {view.emoji}
                          </span>
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="text-[0.9375rem] leading-snug text-ink">
                            {view.text}
                          </span>
                          {view.detail && (
                            <span className="line-clamp-2 text-sm text-ink/80 italic">
                              “{view.detail}”
                            </span>
                          )}
                          <span className="text-xs text-mute">
                            {where && (
                              <span className="font-semibold">
                                {item.group?.emoji && !item.group.is_direct
                                  ? `${item.group.emoji} `
                                  : ''}
                                {where}
                              </span>
                            )}
                            {where && ', '}
                            <time dateTime={item.created_at}>
                              {formatTime(item.created_at, { timeZone })}
                            </time>
                          </span>
                        </span>
                      </>
                    )
                    const rowClass = 'flex items-start gap-3 px-4 py-3'
                    return (
                      <motion.li
                        key={item.id}
                        initial={reduced ? false : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: Math.min(i, 10) * 0.03, duration: 0.25 }}
                      >
                        {view.link ? (
                          <Link
                            {...view.link}
                            className={cn(
                              rowClass,
                              'outline-offset-[-2px] transition-colors hover:bg-sunken/70',
                            )}
                          >
                            {body}
                          </Link>
                        ) : (
                          <div className={rowClass}>{body}</div>
                        )}
                      </motion.li>
                    )
                  })}
                </ul>
              </Card>
            </section>
          ))}
          {feed.hasNextPage && (
            <Button
              variant="secondary"
              className="self-center"
              loading={feed.isFetchingNextPage}
              onClick={() => void feed.fetchNextPage()}
            >
              {t('activity.loadMore')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
