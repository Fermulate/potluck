// Connects and disconnects a user's calendar account. POST JSON, signed in:
//   { action: 'start', provider }               -> { url }          the provider's consent page
//   { action: 'finish', provider, code, state } -> { ok, email }    after the provider redirects back
//   { action: 'disconnect', provider }          -> { ok }           removes the Potluck calendar,
//                                                                   revokes the token, drops the row
// Errors: 400 invalid_request, calendar_link_expired, calendar_scope_missing; 401
// not_authenticated; 502 calendar_provider_error; 503 calendar_not_configured.
// The redirect URI is built here (APP_URL/me/calendar), never taken from the client.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { adminClient } from '../_shared/admin.ts'
import { pkce, randomToken, sha256Hex } from '../_shared/calendar/crypto.ts'
import { ProviderError, type CalendarProvider } from '../_shared/calendar/provider.ts'
import { providerFromEnv } from '../_shared/calendar/providers.ts'
import { refreshTokenOf } from '../_shared/calendar/store.ts'
import { acceptGrant, removeRemote } from '../_shared/calendar/sync.ts'
import { corsHeaders, json } from '../_shared/http.ts'

const appUrl = (Deno.env.get('APP_URL') ?? 'https://potluck.fermulate.com').replace(/\/$/, '')
const redirectUri = `${appUrl}/me/calendar`
const STATE_TTL_MS = 10 * 60 * 1000
const PURGE_AFTER_MS = 60 * 60 * 1000

type Db = ReturnType<typeof adminClient>

async function syncEnabled(db: Db): Promise<boolean> {
  const { data } = await db
    .from('app_config')
    .select('value')
    .eq('key', 'google_calendar_sync')
    .maybeSingle()
  return data?.value === true
}

async function start(db: Db, uid: string, provider: CalendarProvider) {
  if (!(await syncEnabled(db))) return json({ error: 'calendar_not_configured' }, 503)
  await db
    .from('calendar_oauth_states')
    .delete()
    .lt('created_at', new Date(Date.now() - PURGE_AFTER_MS).toISOString())
  const state = randomToken()
  const { verifier, challenge } = await pkce()
  const { error } = await db.from('calendar_oauth_states').insert({
    state_hash: await sha256Hex(state),
    user_id: uid,
    provider: provider.id,
    code_verifier: verifier,
  })
  if (error) return json({ error: error.message }, 500)
  return json({ url: provider.authorizeUrl({ redirectUri, state, codeChallenge: challenge }) })
}

async function finish(
  db: Db,
  uid: string,
  provider: CalendarProvider,
  code: unknown,
  state: unknown,
) {
  if (typeof code !== 'string' || typeof state !== 'string' || !code || !state) {
    return json({ error: 'invalid_request' }, 400)
  }
  // Single use: the row goes whatever happens next.
  const { data: pending } = await db
    .from('calendar_oauth_states')
    .delete()
    .eq('state_hash', await sha256Hex(state))
    .select('user_id, provider, code_verifier, created_at')
    .maybeSingle()
  if (
    !pending ||
    pending.user_id !== uid ||
    pending.provider !== provider.id ||
    Date.now() - new Date(pending.created_at).getTime() > STATE_TTL_MS
  ) {
    return json({ error: 'calendar_link_expired' }, 400)
  }

  let grant
  try {
    grant = await provider.exchangeCode({ code, codeVerifier: pending.code_verifier, redirectUri })
  } catch (err) {
    if (err instanceof ProviderError && err.kind === 'auth') {
      return json({ error: 'calendar_link_expired' }, 400)
    }
    return json({ error: 'calendar_provider_error' }, 502)
  }
  const accepted = await acceptGrant(provider, grant)
  if (!accepted.ok) return json({ error: accepted.error }, 400)

  // Another account than before: clear out the old account's Potluck calendar first.
  const { data: previous } = await db
    .from('calendar_connections')
    .select('id, account_email, calendar_id')
    .eq('user_id', uid)
    .eq('provider', provider.id)
    .maybeSingle()
  if (
    previous?.account_email &&
    previous.account_email.toLowerCase() !== accepted.email?.toLowerCase()
  ) {
    await removeRemote(provider, await refreshTokenOf(db, previous.id), previous.calendar_id)
  }

  const { error } = await db.rpc('calendar_connection_save', {
    target: uid,
    provider: provider.id,
    account_email: accepted.email,
    refresh_token: accepted.refreshToken,
  })
  if (error) return json({ error: error.message }, 500)
  return json({ ok: true, email: accepted.email })
}

async function disconnect(db: Db, uid: string, providerId: string) {
  const { data: connection } = await db
    .from('calendar_connections')
    .select('id, calendar_id')
    .eq('user_id', uid)
    .eq('provider', providerId)
    .maybeSingle()
  if (!connection) return json({ ok: true })
  const provider = providerFromEnv(providerId, Deno.env.toObject())
  if (provider) {
    await removeRemote(provider, await refreshTokenOf(db, connection.id), connection.calendar_id)
  }
  // The row's delete trigger drops its Vault secrets; its sync items cascade.
  const { error } = await db.from('calendar_connections').delete().eq('id', connection.id)
  if (error) return json({ error: error.message }, 500)
  return json({ ok: true })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const authorization = req.headers.get('Authorization')
  if (!authorization) return json({ error: 'not_authenticated' }, 401)
  const asUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: userData, error: userError } = await asUser.auth.getUser()
  if (userError || !userData.user) return json({ error: 'not_authenticated' }, 401)
  const uid = userData.user.id
  // Everything below runs with the service role, which skips private.check_request(). One read
  // as the caller applies it: a half signed in session (mfa_required) or one signed out elsewhere
  // (session_ended) must not link a calendar account that would then receive this user's plans.
  const { error: sessionError } = await asUser.from('calendar_connections').select('id').limit(1)
  if (sessionError) return json({ error: sessionError.message }, 403)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body.provider !== 'string') return json({ error: 'invalid_request' }, 400)
  const db = adminClient()

  if (body.action === 'disconnect') return disconnect(db, uid, body.provider)
  if (body.action !== 'start' && body.action !== 'finish') {
    return json({ error: 'invalid_request' }, 400)
  }
  const provider = providerFromEnv(body.provider, Deno.env.toObject())
  if (!provider) return json({ error: 'calendar_not_configured' }, 503)
  return body.action === 'start'
    ? start(db, uid, provider)
    : finish(db, uid, provider, body.code, body.state)
})
