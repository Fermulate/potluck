import type * as AuthModule from '@/lib/auth'
import { formatDate, formatTime, t } from '@potluck/i18n'
import { toast, Toaster } from '@potluck/ui'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/render'
import { db, resetDb } from '@/test/supabase'
import { CalendarCallbackPage, GoogleCalendarRow } from './google-calendar'

vi.mock('@/lib/supabase', () => import('@/test/supabase'))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  useUserId: () => 'u-ava',
}))

const CONSENT = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=st-1'

function connection(over: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    user_id: 'u-ava',
    provider: 'google',
    account_email: 'ava@example.test',
    status: 'active',
    last_synced_at: null,
    created_at: '2026-11-29T10:00:00Z',
    ...over,
  }
}

function seed({ on = true, linked = [] as Record<string, unknown>[] } = {}) {
  return resetDb({
    tables: {
      app_config: [{ key: 'google_calendar_sync', value: on }],
      profiles: [{ id: 'u-ava', timezone: 'UTC' }],
      calendar_connections: linked,
    },
  })
}

const refused = (code: string) => ({
  error: { message: 'non-2xx', context: { json: async () => ({ error: code }) } },
})

function functionBodies() {
  return db()
    .calls.filter((c) => c.kind === 'functions')
    .map((c) => (c.args[0] as { body: unknown }).body)
}

const assign = vi.fn()

beforeEach(() => {
  sessionStorage.clear()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, assign },
  })
})

afterEach(() => {
  assign.mockReset()
})

function renderRow() {
  return renderWithProviders(
    <>
      <GoogleCalendarRow />
      <Toaster label="Notifications" />
    </>,
  )
}

describe('GoogleCalendarRow', () => {
  it('is hidden while the flag is off and nothing is connected', async () => {
    seed({ on: false })
    const { container } = renderRow()
    await waitFor(() => expect(db().queries('calendar_connections')).toHaveLength(1))
    expect(container).not.toHaveTextContent(t('settings.calendar.google'))
  })

  it('connects: keeps the state for the way back and opens the consent page', async () => {
    seed().respond('functions:calendar-connect', { data: { url: CONSENT } })
    renderRow()
    fireEvent.click(
      await screen.findByRole('button', { name: t('settings.calendar.connectGoogle') }),
    )
    await waitFor(() => expect(assign).toHaveBeenCalledWith(CONSENT))
    expect(sessionStorage.getItem('potluck.calendar-connect-state')).toBe('st-1')
    expect(functionBodies()).toEqual([{ action: 'start' }])
  })

  it('says why a connect could not start', async () => {
    seed().respond('functions:calendar-connect', refused('calendar_not_configured'))
    renderRow()
    fireEvent.click(
      await screen.findByRole('button', { name: t('settings.calendar.connectGoogle') }),
    )
    expect(await screen.findByText(t('settings.calendar.errors.notConfigured'))).toBeVisible()
    expect(assign).not.toHaveBeenCalled()
  })

  it('shows the linked account and when it last updated, and disconnects', async () => {
    seed({ linked: [connection({ last_synced_at: '2026-11-29T12:30:00Z' })] }).respond(
      'functions:calendar-connect',
      { data: { ok: true } },
    )
    renderRow()
    expect(
      await screen.findByText(
        new RegExp(t('settings.calendar.connectedAs', { email: 'ava@example.test' })),
      ),
    ).toBeVisible()
    const at = '2026-11-29T12:30:00Z'
    const updated = t('settings.calendar.updatedAt', {
      time: `${formatDate(at, { timeZone: 'UTC' })}, ${formatTime(at, { timeZone: 'UTC' })}`,
    })
    expect(await screen.findByText((text) => text.includes(updated))).toBeVisible()
    expect(
      screen.queryByRole('button', { name: t('settings.calendar.connectGoogle') }),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: t('settings.calendar.disconnect') }))
    const dialog = await screen.findByRole('dialog', {
      name: t('settings.calendar.disconnectTitle'),
    })
    fireEvent.click(within(dialog).getByRole('button', { name: t('settings.calendar.disconnect') }))
    expect(await screen.findByText(t('settings.calendar.disconnected'))).toBeVisible()
    expect(functionBodies()).toEqual([{ action: 'disconnect' }])
  })

  it('says the calendar is still there when Google could not be reached to disconnect', async () => {
    seed({ linked: [connection()] }).respond(
      'functions:calendar-connect',
      refused('calendar_provider_error'),
    )
    renderRow()
    fireEvent.click(await screen.findByRole('button', { name: t('settings.calendar.disconnect') }))
    const dialog = await screen.findByRole('dialog', {
      name: t('settings.calendar.disconnectTitle'),
    })
    fireEvent.click(within(dialog).getByRole('button', { name: t('settings.calendar.disconnect') }))
    expect(await screen.findByText(t('settings.calendar.errors.unreachable'))).toBeVisible()
    expect(screen.getByRole('button', { name: t('settings.calendar.disconnect') })).toBeVisible()
  })

  it('asks to reconnect when Google refused Potluck', async () => {
    seed({ linked: [connection({ status: 'reconnect' })] })
    renderRow()
    expect(await screen.findByText(t('settings.calendar.reconnectHint'))).toBeVisible()
    expect(screen.getByRole('button', { name: t('settings.calendar.reconnect') })).toBeVisible()
  })

  it('still lets a connected person disconnect while the flag is off', async () => {
    seed({ on: false, linked: [connection({ status: 'reconnect' })] })
    renderRow()
    expect(
      await screen.findByRole('button', { name: t('settings.calendar.disconnect') }),
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: t('settings.calendar.reconnect') }),
    ).not.toBeInTheDocument()
  })

  it('says it is adding plans before the first sync', async () => {
    seed({ linked: [connection({ account_email: null })] })
    renderRow()
    expect(await screen.findByText(new RegExp(t('settings.calendar.firstSync')))).toBeVisible()
    expect(screen.getByText(new RegExp(t('settings.calendar.connected')))).toBeVisible()
  })
})

function renderCallback(props: { code?: string; state?: string; error?: string }) {
  return renderWithProviders(<CalendarCallbackPage {...props} />, { path: '/me/calendar' })
}

// The page navigates away at once, so its toasts are read from the calls, not the screen.
const toasts = () => ({
  success: vi.mocked(toast.success).mock.calls.map((c) => c[0]),
  error: vi.mocked(toast.error).mock.calls.map((c) => c[0]),
})

describe('CalendarCallbackPage', () => {
  beforeEach(() => {
    vi.spyOn(toast, 'success')
    vi.spyOn(toast, 'error')
  })
  afterEach(() => vi.restoreAllMocks())

  it('finishes a connect this tab started, then goes back to Me', async () => {
    seed().respond('functions:calendar-connect', { data: { ok: true, email: 'ava@example.test' } })
    sessionStorage.setItem('potluck.calendar-connect-state', 'st-1')
    const { router } = renderCallback({ code: 'code-1', state: 'st-1' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/me'))
    expect(toasts().success).toEqual([t('settings.calendar.connectedToast')])
    expect(functionBodies()).toEqual([{ action: 'finish', code: 'code-1', state: 'st-1' }])
    expect(sessionStorage.getItem('potluck.calendar-connect-state')).toBeNull()
  })

  it('refuses a state this tab did not send, without calling the server', async () => {
    seed()
    sessionStorage.setItem('potluck.calendar-connect-state', 'st-1')
    const { router } = renderCallback({ code: 'code-1', state: 'someone-else' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/me'))
    expect(toasts().error).toEqual([t('settings.calendar.errors.expired')])
    expect(functionBodies()).toEqual([])
  })

  it('says nothing was connected when the person said no on Google', async () => {
    seed()
    const { router } = renderCallback({ error: 'access_denied' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/me'))
    expect(toasts().error).toEqual([t('settings.calendar.errors.denied')])
    expect(functionBodies()).toEqual([])
  })

  it('passes on what the server refused', async () => {
    seed().respond('functions:calendar-connect', refused('calendar_scope_missing'))
    sessionStorage.setItem('potluck.calendar-connect-state', 'st-1')
    const { router } = renderCallback({ code: 'code-1', state: 'st-1' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/me'))
    expect(toasts().error).toEqual([t('settings.calendar.errors.scopeMissing')])
  })
})
