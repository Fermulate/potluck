import {
  notificationPrefKeys,
  notificationPrefsQueryOptions,
  setNotificationPref,
  type NotificationCategory,
  type NotificationPref,
} from '@potluck/api'
import { t } from '@potluck/i18n'
import { Button, cn, MoreOptions, Skeleton, Switch, toast } from '@potluck/ui'
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlarmClock,
  ArrowRightLeft,
  BellRing,
  CalendarHeart,
  MessageCircle,
  PencilLine,
  Receipt,
  ScrollText,
  UserPlus,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useUserId } from '@/lib/auth'
import { LoadProblem } from '@/features/shell/load-problem'
import { loadProblem, loadProblemText } from '@/features/shell/load-state'
import { useFlag } from '@/lib/queries'
import { supabase } from '@/lib/supabase'
import type { PushState } from './use-web-push'

/** Same tiles as the inbox rows, so a setting looks like the notifications it controls. */
const LOOK: Record<NotificationCategory, { icon: ReactNode; tile: string }> = {
  expense_added: { icon: <Receipt />, tile: 'bg-tomato-soft text-tomato-ink' },
  expense_changed: { icon: <PencilLine />, tile: 'bg-tomato-soft text-tomato-ink' },
  payments: { icon: <ArrowRightLeft />, tile: 'bg-olive-soft text-olive-ink' },
  comments: { icon: <MessageCircle />, tile: 'bg-sunken text-ink' },
  groups: { icon: <UserPlus />, tile: 'bg-plum-soft text-plum-ink' },
  plans: { icon: <CalendarHeart />, tile: 'bg-saffron-soft text-saffron-ink' },
  reminders: { icon: <AlarmClock />, tile: 'bg-saffron-soft text-saffron-ink' },
  monthly_summary: { icon: <ScrollText />, tile: 'bg-olive-soft text-olive-ink' },
}

type Channel = 'push' | 'email'
interface Change {
  category: NotificationCategory
  channel: Channel
  on: boolean
}

/** This device's web push, from `useWebPush` on the Me page. */
export interface DevicePush {
  state: PushState
  busy: boolean
  enable: () => Promise<boolean>
}

function useSavePref(userId: string) {
  const queryClient = useQueryClient()
  const key = notificationPrefKeys.mine(userId)
  return useMutation({
    mutationFn: ({ category, channel, on }: Change) =>
      setNotificationPref(supabase, category, { [channel]: on }),
    onMutate: async ({ category, channel, on }) => {
      // The switch moves right away; say why it has not saved yet. A toast stays in view on a
      // phone, where a note under the list would be off screen.
      if (!onlineManager.isOnline()) {
        toast(t('settings.notificationPrefs.offline'), { id: 'notification-prefs-offline' })
      }
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData<NotificationPref[]>(key)
      queryClient.setQueryData<NotificationPref[]>(key, (rows) =>
        rows?.map((row) => (row.category === category ? { ...row, [channel]: on } : row)),
      )
      return { previous }
    },
    onError: (_error, _change, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous)
      toast.error(t('settings.notificationPrefs.failed'))
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  })
}

function Tile({ category }: { category: NotificationCategory }) {
  const look = LOOK[category]
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-9 place-items-center rounded-[0.75rem] [&_svg]:size-[1.125rem]',
        look.tile,
      )}
    >
      {look.icon}
    </span>
  )
}

function Words({ category }: { category: NotificationCategory }) {
  return (
    <span className="min-w-0">
      <span className="block text-[0.9375rem] font-semibold">
        {t(`settings.notificationPrefs.categories.${category}.label`)}
      </span>
      <span className="block text-sm text-mute">
        {t(`settings.notificationPrefs.categories.${category}.hint`)}
      </span>
    </span>
  )
}

/** Why push switches look quiet on this device, and how to wake them. */
function PushHere({ push }: { push: DevicePush }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card bg-sunken px-3 py-2.5 text-sm">
      <BellRing aria-hidden className="size-4 shrink-0 text-mute" />
      <span className="min-w-0 flex-1 text-mute">
        {/* "Blocked in your browser settings" is already under the device switch above. */}
        {t('settings.notificationPrefs.pushOffHere')}
      </span>
      {push.state === 'off' && (
        <Button
          size="sm"
          variant="secondary"
          loading={push.busy}
          onClick={async () => {
            try {
              await push.enable()
            } catch {
              toast.error(t('settings.notifications.pushFailed'))
            }
          }}
        >
          {t('settings.notificationPrefs.turnOnPush')}
        </Button>
      )}
    </div>
  )
}

/**
 * Per type push and email settings, for the whole account (every device). The inbox always gets
 * everything. The email column shows once `app_config.email_notifications` is on. With `push`, the push column dims while this
 * device is not subscribed and says how to fix that.
 */
export function NotificationPrefs({ push }: { push?: DevicePush }) {
  const userId = useUserId()
  const emailOn = useFlag('email_notifications')
  const prefs = useQuery(notificationPrefsQueryOptions(supabase, userId))
  const save = useSavePref(userId)
  const channels: Channel[] = emailOn ? ['push', 'email'] : ['push']
  const pushQuiet = !!push && push.state !== 'on' && push.state !== 'loading'
  // The monthly summary has its own row below: an inbox card, and an email switch once email is on.
  const rows = (prefs.data ?? []).filter(
    (p) => p.category !== 'monthly_summary' && channels.some((c) => p[`${c}_allowed`]),
  )
  const summary = prefs.data?.find((p) => p.category === 'monthly_summary')
  const change = (category: NotificationCategory, channel: Channel, on: boolean) =>
    save.mutate({ category, channel, on })

  const problem = loadProblem(prefs)
  const on = rows.filter((p) => channels.some((c) => p[`${c}_allowed`] && p[c])).length

  return (
    <MoreOptions
      label={t('settings.notificationPrefs.title')}
      summary={
        problem
          ? loadProblemText(problem)
          : prefs.data
            ? t('settings.notificationPrefs.summary', { on, total: rows.length })
            : t('common.loading')
      }
    >
      <p className="text-sm text-mute">
        {emailOn ? t('settings.notificationPrefs.hint') : t('settings.notificationPrefs.hintPush')}
      </p>
      {pushQuiet && <PushHere push={push} />}
      {problem ? (
        <LoadProblem inline query={problem} />
      ) : prefs.isPending ? (
        <div className="grid gap-3" aria-hidden>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : (
        <div>
          <div
            aria-hidden
            className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-end gap-3 pb-1"
          >
            <span />
            <span />
            <span className="flex gap-3">
              {channels.map((c) => (
                <span key={c} className="w-12 text-center text-xs font-semibold text-mute">
                  {t(`settings.notificationPrefs.${c}`)}
                </span>
              ))}
            </span>
          </div>
          <ul aria-label={t('settings.notificationPrefs.title')} className="grid">
            {rows.map((pref) => {
              const label = t(`settings.notificationPrefs.categories.${pref.category}.label`)
              return (
                <li
                  key={pref.category}
                  className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-3 border-t border-line py-3"
                >
                  <Tile category={pref.category} />
                  <Words category={pref.category} />
                  <span className="flex gap-3">
                    {channels.map((channel) =>
                      pref[`${channel}_allowed`] ? (
                        <span
                          key={channel}
                          className={cn(
                            'grid w-12 place-items-center transition-opacity',
                            channel === 'push' && pushQuiet && 'opacity-50',
                          )}
                        >
                          <Switch
                            aria-label={t('settings.notificationPrefs.channel', {
                              category: label,
                              channel: t(`settings.notificationPrefs.${channel}`),
                            })}
                            checked={pref[channel]}
                            onCheckedChange={(on) => change(pref.category, channel, on)}
                          />
                        </span>
                      ) : (
                        <span key={channel} aria-hidden className="w-12" />
                      ),
                    )}
                  </span>
                </li>
              )
            })}
            {summary && (
              <li className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-3 border-t border-line py-3">
                <Tile category="monthly_summary" />
                <div className="grid gap-3">
                  <span className="min-w-0">
                    <span className="block text-[0.9375rem] font-semibold">
                      {t('settings.notificationPrefs.categories.monthly_summary.label')}
                    </span>
                    <span className="block text-sm text-mute">
                      {emailOn
                        ? t('settings.notificationPrefs.categories.monthly_summary.hintEmail')
                        : t('settings.notificationPrefs.categories.monthly_summary.hint')}
                    </span>
                  </span>
                  {/* A labelled switch, not the columns: the summary is never a push. */}
                  {emailOn && (
                    <Switch
                      label={t('settings.notificationPrefs.summaryEmail')}
                      aria-label={t('settings.notificationPrefs.channel', {
                        category: t('settings.notificationPrefs.categories.monthly_summary.label'),
                        channel: t('settings.notificationPrefs.summaryEmail'),
                      })}
                      checked={summary.email}
                      onCheckedChange={(on) => change('monthly_summary', 'email', on)}
                    />
                  )}
                </div>
              </li>
            )}
          </ul>
        </div>
      )}
    </MoreOptions>
  )
}
