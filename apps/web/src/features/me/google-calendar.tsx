import {
  calendarConnectionKeys,
  calendarConnectionsQueryOptions,
  disconnectCalendar,
  finishCalendarConnect,
  startCalendarConnect,
  type CalendarConnection,
} from '@potluck/api'
import { formatDate, formatTime, t } from '@potluck/i18n'
import { Button, ConfirmDialog, LoadingDots, toast } from '@potluck/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { CalendarCheck, Link2Off, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Help } from '@/features/help/help'
import { useUserId } from '@/lib/auth'
import { errorCode, errorMessage } from '@/lib/errors'
import { useFlag, useViewerTimezone } from '@/lib/queries'
import { supabase } from '@/lib/supabase'

/** The OAuth `state` this tab sent to Google, checked when Google sends the browser back. */
const STATE_KEY = 'potluck.calendar-connect-state'

const CODES = {
  calendar_not_configured: 'settings.calendar.errors.notConfigured',
  calendar_link_expired: 'settings.calendar.errors.expired',
  calendar_scope_missing: 'settings.calendar.errors.scopeMissing',
  calendar_provider_error: 'settings.calendar.errors.failed',
} as const

function connectError(error: unknown): string {
  const code = error instanceof Error ? error.message : ''
  return code in CODES ? t(CODES[code as keyof typeof CODES]) : errorMessage(error)
}

/** Why a disconnect stopped: Google could not be reached to delete the calendar. */
function disconnectError(error: unknown): string {
  return errorCode(error) === 'calendar_provider_error'
    ? t('settings.calendar.errors.unreachable')
    : errorMessage(error)
}

function rememberState(state: string | null) {
  try {
    if (state) sessionStorage.setItem(STATE_KEY, state)
    else sessionStorage.removeItem(STATE_KEY)
  } catch {
    // Storage blocked: the callback then refuses, and the person tries again.
  }
}

function rememberedState(): string | null {
  try {
    return sessionStorage.getItem(STATE_KEY)
  } catch {
    return null
  }
}

/** Sends the browser to Google's consent page; it comes back to `/me/calendar`. */
async function connectGoogle() {
  const url = await startCalendarConnect(supabase)
  rememberState(new URL(url).searchParams.get('state'))
  window.location.assign(url)
}

function Status({ connection }: { connection: CalendarConnection }) {
  const timeZone = useViewerTimezone()
  if (connection.status === 'reconnect') {
    return <p className="text-sm text-tomato-ink">{t('settings.calendar.reconnectHint')}</p>
  }
  const synced = connection.last_synced_at
  return (
    <p className="text-sm text-mute">
      {connection.account_email
        ? t('settings.calendar.connectedAs', { email: connection.account_email })
        : t('settings.calendar.connected')}
      {'. '}
      {synced
        ? t('settings.calendar.updatedAt', {
            time: `${formatDate(synced, { timeZone })}, ${formatTime(synced, { timeZone })}`,
          })
        : t('settings.calendar.firstSync')}
    </p>
  )
}

/**
 * Google Calendar push sync on Me: connect, see the linked account and when it last updated,
 * reconnect after Google refused Potluck's access, disconnect. Shown while the flag is on, and
 * always to someone who is connected, so they can disconnect.
 */
export function GoogleCalendarRow() {
  const userId = useUserId()
  const queryClient = useQueryClient()
  const enabled = useFlag('google_calendar_sync')
  const { data: connections = [] } = useQuery(calendarConnectionsQueryOptions(supabase, userId))
  const connection = connections.find((c) => c.provider === 'google')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)

  if (!enabled && !connection) return null

  async function onConnect() {
    setBusy(true)
    try {
      await connectGoogle()
    } catch (error) {
      toast.error(connectError(error))
      setBusy(false)
    }
  }

  async function onDisconnect() {
    try {
      await disconnectCalendar(supabase)
      toast.success(t('settings.calendar.disconnected'))
    } catch (error) {
      toast.error(disconnectError(error))
    } finally {
      await queryClient.invalidateQueries({ queryKey: calendarConnectionKeys.all(userId) })
    }
  }

  return (
    <div className="grid gap-3 border-t border-line pt-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold">{t('settings.calendar.google')}</p>
          <p className="text-sm text-mute">{t('settings.calendar.googleHint')}</p>
        </div>
        <Help topic="googleCalendar" />
      </div>
      {connection && <Status connection={connection} />}
      <div className="flex flex-wrap gap-2">
        {(!connection || connection.status === 'reconnect') && enabled && (
          <Button
            size="sm"
            variant="ink"
            leadingIcon={connection ? <RefreshCw /> : <CalendarCheck />}
            loading={busy}
            onClick={onConnect}
          >
            {connection ? t('settings.calendar.reconnect') : t('settings.calendar.connectGoogle')}
          </Button>
        )}
        {connection && (
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Link2Off />}
            onClick={() => setConfirm(true)}
          >
            {t('settings.calendar.disconnect')}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('settings.calendar.disconnectTitle')}
        description={t('settings.calendar.disconnectHint')}
        confirmLabel={t('settings.calendar.disconnect')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        tone="danger"
        onConfirm={onDisconnect}
      />
    </div>
  )
}

/**
 * Where Google sends the browser back. The `state` must be the one this tab sent (so nobody can
 * make this browser finish a connect they started), then the server trades the code for tokens.
 */
export function CalendarCallbackPage({
  code,
  state,
  error,
}: {
  code?: string
  state?: string
  error?: string
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const userId = useUserId()
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    const expected = rememberedState()
    rememberState(null)

    async function finish() {
      if (error)
        throw new Error(error === 'access_denied' ? 'access_denied' : 'calendar_provider_error')
      if (!code || !state || state !== expected) throw new Error('calendar_link_expired')
      await finishCalendarConnect(supabase, code, state)
    }

    finish()
      .then(() => toast.success(t('settings.calendar.connectedToast')))
      .catch((failure: unknown) =>
        toast.error(
          failure instanceof Error && failure.message === 'access_denied'
            ? t('settings.calendar.errors.denied')
            : connectError(failure),
        ),
      )
      .finally(() => {
        void queryClient.invalidateQueries({ queryKey: calendarConnectionKeys.all(userId) })
        void navigate({ to: '/me', replace: true })
      })
  }, [code, state, error, navigate, queryClient, userId])

  return (
    <div className="grid min-h-[50vh] place-items-center gap-3 px-4 text-center">
      <div className="grid justify-items-center gap-3">
        <LoadingDots />
        <p className="font-semibold">{t('settings.calendar.connecting')}</p>
      </div>
    </div>
  )
}
