import { act, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSupabase } from '@/lib/auth'
import { renderWithProviders } from '@/test/render'
import { emitAuth, resetDb } from '@/test/supabase'
import { useAuthRedirects } from './use-auth-redirects'

vi.mock('@/lib/supabase', () => import('@/test/supabase'))

function Probe() {
  useAuthRedirects()
  return <p>signed in screen</p>
}

async function renderAt(path: string) {
  const view = renderWithProviders(<Probe />, { path })
  await screen.findByText('signed in screen')
  return view
}

describe('useAuthRedirects', () => {
  // Auth events flow once the client has loaded, which any signed in screen does.
  beforeAll(async () => {
    await loadSupabase()
  })

  beforeEach(() => {
    resetDb()
  })

  it('drops cached data and leaves private screens on sign out', async () => {
    const { router, queryClient } = await renderAt('/groups')
    queryClient.setQueryData(['potluck', 'groups'], ['secret'])
    act(() => emitAuth('SIGNED_OUT'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
    expect(queryClient.getQueryData(['potluck', 'groups'])).toBeUndefined()
  })

  it('still leaves when the sign out came before the app was listening', async () => {
    // A page opened with a session the server had ended: its first requests, sent while the
    // router loads, sign it out before any screen is on.
    act(() => emitAuth('SIGNED_OUT'))
    const { router } = await renderAt('/groups')
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
  })

  it.each([
    '/',
    '/sign-up',
    '/join/hikecrew-demo',
    '/auth/callback',
    '/forgot-password',
    '/poll',
    '/p/abc123',
  ])('stays on the public page %s after sign out', async (path) => {
    const { router } = await renderAt(path)
    act(() => emitAuth('SIGNED_OUT'))
    await act(async () => {})
    expect(router.state.location.pathname).toBe(path)
  })

  it('opens the reset form from a recovery link', async () => {
    const { router } = await renderAt('/home')
    act(() => emitAuth('PASSWORD_RECOVERY'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/reset-password'))
  })

  it('asks the guard again once the session knows it owes a code', async () => {
    const { router } = await renderAt('/home')
    const invalidate = vi.spyOn(router, 'invalidate')
    const claims = btoa(JSON.stringify({ aal: 'aal1' }))
    act(() =>
      emitAuth('TOKEN_REFRESHED', {
        access_token: `x.${claims}.x`,
        user: { id: 'u-1', factors: [{ status: 'verified' }] },
      }),
    )
    await waitFor(() => expect(invalidate).toHaveBeenCalled())
  })

  it('ignores other auth events and stops listening on unmount', async () => {
    const { router, unmount } = await renderAt('/home')
    act(() => emitAuth('TOKEN_REFRESHED'))
    await act(async () => {})
    expect(router.state.location.pathname).toBe('/home')
    unmount()
    emitAuth('SIGNED_OUT')
    await act(async () => {})
    expect(router.state.location.pathname).toBe('/home')
  })
})
