// Personal calendar subscription: GET /functions/v1/ics-feed?token=...
// The token (from calendar_feed_token()) is the credential, so this function does not require a
// JWT. The plans are the same ones Google sync pushes (calendar_events_for and toEntries), from
// 60 days back.
import { adminClient } from '../_shared/admin.ts'
import { toEntries } from '../_shared/calendar/entries.ts'
import { renderFeed } from './ics.ts'

const appUrl = Deno.env.get('APP_URL') ?? 'https://potluck.fermulate.com'

Deno.serve(async (req) => {
  const token = new URL(req.url).searchParams.get('token')
  if (!token || token.length < 32) return new Response('Not found', { status: 404 })

  const db = adminClient()
  const { data: owner } = await db
    .from('calendar_feed_tokens')
    .select('user_id')
    .eq('token', token)
    .maybeSingle()
  if (!owner) return new Response('Not found', { status: 404 })

  const { data: profile } = await db
    .from('profiles')
    .select('deleted_at, locale')
    .eq('id', owner.user_id)
    .maybeSingle()
  if (!profile || profile.deleted_at) return new Response('Not found', { status: 404 })

  const since = new Date(Date.now() - 1000 * 60 * 60 * 24 * 60).toISOString()
  const { data: rows, error } = await db.rpc('calendar_events_for', {
    target: owner.user_id,
    since,
  })
  if (error) return new Response('Try again later', { status: 503 })

  return new Response(renderFeed(toEntries(rows ?? [], appUrl, profile.locale), new Date()), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'private, max-age=900',
    },
  })
})
