import { describe, expect, it } from 'vitest'
import {
  calendarConnectionKeys,
  calendarConnectionsQueryOptions,
  disconnectCalendar,
  fetchCalendarConnections,
  finishCalendarConnect,
  startCalendarConnect,
} from './calendar'
import { fakeSupabase } from './testing/fake-supabase'

const refused = (code: string) => ({
  error: { message: 'non-2xx', context: { json: async () => ({ error: code }) } },
})

describe('calendar connections', () => {
  it('lists only the caller links, with an unknown status read as active', async () => {
    const fake = fakeSupabase({
      tables: {
        calendar_connections: [
          {
            id: 'c1',
            user_id: 'u1',
            provider: 'google',
            account_email: 'maya@example.com',
            status: 'reconnect',
            last_synced_at: null,
            created_at: '2026-11-29T10:00:00Z',
          },
          {
            id: 'c2',
            user_id: 'u2',
            provider: 'google',
            account_email: null,
            status: 'active',
            last_synced_at: null,
            created_at: '2026-11-29T10:00:00Z',
          },
        ],
      },
    })
    const rows = await fetchCalendarConnections(fake.client, 'u1')
    expect(rows.map((r) => [r.id, r.status])).toEqual([['c1', 'reconnect']])

    const odd = fakeSupabase().respond('from:calendar_connections', {
      data: [{ id: 'c3', status: 'paused' }],
    })
    expect((await fetchCalendarConnections(odd.client, 'u1'))[0]!.status).toBe('active')
  })

  it('passes read errors through and keys the query per user', async () => {
    const boom = { message: 'mfa_required' }
    const fake = fakeSupabase().respond('from:calendar_connections', { error: boom })
    await expect(fetchCalendarConnections(fake.client, 'u1')).rejects.toBe(boom)
    expect(calendarConnectionsQueryOptions(fake.client, 'u1').queryKey).toEqual(
      calendarConnectionKeys.all('u1'),
    )
  })
})

describe('calendar-connect', () => {
  it('starts a connect and hands back the consent page', async () => {
    const fake = fakeSupabase().respond('functions:calendar-connect', {
      data: { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=s' },
    })
    expect(await startCalendarConnect(fake.client, 'google')).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth?state=s',
    )
    expect(fake.calls).toEqual([
      {
        kind: 'functions',
        name: 'calendar-connect',
        args: [{ method: 'POST', body: { action: 'start', provider: 'google' } }],
      },
    ])
  })

  it('finishes with the code and state from the redirect', async () => {
    const fake = fakeSupabase().respond('functions:calendar-connect', {
      data: { ok: true, email: 'maya@example.com' },
    })
    expect(await finishCalendarConnect(fake.client, 'google', 'code1', 'state1')).toBe(
      'maya@example.com',
    )
    expect(fake.calls[0]).toEqual({
      kind: 'functions',
      name: 'calendar-connect',
      args: [
        {
          method: 'POST',
          body: { action: 'finish', provider: 'google', code: 'code1', state: 'state1' },
        },
      ],
    })
  })

  it('disconnects, and turns refusals into their codes', async () => {
    const ok = fakeSupabase().respond('functions:calendar-connect', { data: { ok: true } })
    await disconnectCalendar(ok.client, 'google')
    expect(ok.calls[0]).toMatchObject({
      args: [{ body: { action: 'disconnect', provider: 'google' } }],
    })

    const off = fakeSupabase().respond(
      'functions:calendar-connect',
      refused('calendar_not_configured'),
    )
    await expect(startCalendarConnect(off.client, 'google')).rejects.toThrow(
      'calendar_not_configured',
    )
    const late = fakeSupabase().respond(
      'functions:calendar-connect',
      refused('calendar_link_expired'),
    )
    await expect(finishCalendarConnect(late.client, 'google', 'c', 's')).rejects.toThrow(
      'calendar_link_expired',
    )
  })
})
