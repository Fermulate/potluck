// Run with `pnpm test:functions`. The Google connect request and the credential gate.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pkce } from './crypto.ts'
import { FAKE_CLIENT, FakeGoogle } from './fake-google.ts'
import { GOOGLE_CALENDAR_SCOPE, googleFromEnv, googleProvider } from './google.ts'

test('the consent URL asks for the least scope, offline access and PKCE', async () => {
  const provider = googleProvider(FAKE_CLIENT)
  const { challenge } = await pkce()
  const url = new URL(
    provider.authorizeUrl({
      redirectUri: 'https://potluck.test/me/calendar',
      state: 's1',
      codeChallenge: challenge,
    }),
  )
  assert.equal(`${url.origin}${url.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: FAKE_CLIENT.clientId,
    redirect_uri: 'https://potluck.test/me/calendar',
    response_type: 'code',
    scope: `openid email ${GOOGLE_CALENDAR_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent',
    state: 's1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
})

test('a code exchanges with its PKCE verifier for a refresh token, the scopes and the email', async () => {
  const google = new FakeGoogle()
  const provider = googleProvider({ ...FAKE_CLIENT, fetch: google.fetch })
  const { verifier } = await pkce()
  const redirectUri = 'https://potluck.test/me/calendar'
  const scopes = ['openid', 'email', GOOGLE_CALENDAR_SCOPE]
  const code = await google.issueCode({
    codeVerifier: verifier,
    redirectUri,
    scopes,
    email: 'ann@gmail.test',
  })

  const grant = await provider.exchangeCode({ code, codeVerifier: verifier, redirectUri })
  assert.equal(grant.email, 'ann@gmail.test')
  assert.deepEqual(grant.scopes, scopes)
  assert.ok(grant.refreshToken && google.refreshTokens.has(grant.refreshToken))
})

test('a code with the wrong PKCE verifier is refused as an auth error', async () => {
  const google = new FakeGoogle()
  const provider = googleProvider({ ...FAKE_CLIENT, fetch: google.fetch })
  const redirectUri = 'https://potluck.test/me/calendar'
  const code = await google.issueCode({
    codeVerifier: 'a'.repeat(43),
    redirectUri,
    scopes: [],
    email: 'x@test',
  })
  await assert.rejects(provider.exchangeCode({ code, codeVerifier: 'b'.repeat(43), redirectUri }), {
    kind: 'auth',
    code: 'invalid_grant',
  })
})

test('a network failure is a retry', async () => {
  const provider = googleProvider({
    ...FAKE_CLIENT,
    fetch: async () => {
      throw new TypeError('fetch failed')
    },
  })
  await assert.rejects(provider.refresh('rt'), { kind: 'retry', code: 'network' })
})

test('Google is connectable only with both of its secrets', () => {
  const env = { GOOGLE_CALENDAR_CLIENT_ID: 'id', GOOGLE_CALENDAR_CLIENT_SECRET: 'secret' }
  const url = googleFromEnv(env)?.authorizeUrl({
    redirectUri: 'https://potluck.test/me/calendar',
    state: 's1',
    codeChallenge: 'c1',
  })
  assert.equal(new URL(url!).searchParams.get('client_id'), 'id')
  assert.equal(googleFromEnv({ GOOGLE_CALENDAR_CLIENT_ID: 'id' }), null)
  assert.equal(googleFromEnv({ GOOGLE_CALENDAR_CLIENT_SECRET: 'secret' }), null)
  assert.equal(googleFromEnv({}), null)
})

test('a request Google refuses as invalid is rejected, an outage is a retry', async () => {
  const answers = [new Response('{}', { status: 400 }), new Response('{}', { status: 503 })]
  const provider = googleProvider({ ...FAKE_CLIENT, fetch: async () => answers.shift()! })
  await assert.rejects(provider.deleteEvent('at', 'cal', 'ev'), {
    kind: 'rejected',
    code: 'http_400',
  })
  await assert.rejects(provider.deleteEvent('at', 'cal', 'ev'), { kind: 'retry', code: 'http_503' })
})
