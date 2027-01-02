import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet, useRouterState } from '@tanstack/react-router'
import { t } from '@potluck/i18n'
import { dismissStaleErrors, Toaster, useMediaQuery } from '@potluck/ui'
import { Fragment, useEffect } from 'react'
import { OfflineBanner } from '@/features/shell/offline'
import { RouteError } from '@/features/shell/route-error'
import { useAuthRedirects } from '@/features/shell/use-auth-redirects'
import { useLocale } from '@/lib/language'
import { useTheme } from '@/styles/use-theme'

export interface RouterContext {
  queryClient: QueryClient
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  // Errors in a screen land in the router's defaultErrorComponent (main.tsx), inside the app
  // frame; this one catches anything that breaks the root itself.
  errorComponent: RouteError,
})

function RootLayout() {
  const { resolved } = useTheme()
  // The side rail starts at lg; below that the tab bar owns the bottom edge.
  const desktop = useMediaQuery('(min-width: 64rem)')
  useAuthRedirects()
  const path = useRouterState({ select: (s) => s.location.pathname })
  useEffect(dismissStaleErrors, [path])
  // Strings are read at render time, so a language switch redraws every screen from here.
  const locale = useLocale()
  return (
    <>
      <Fragment key={locale}>
        <Outlet />
        <OfflineBanner />
      </Fragment>
      {/* At the bottom, clear of page titles, back buttons and section tabs. */}
      <Toaster
        label={t('toast.region')}
        theme={resolved}
        position={desktop ? 'bottom-right' : 'bottom-center'}
        // Tablets have the tab bar too, but are too wide for Sonner's phone offset.
        offset={desktop ? 16 : { bottom: '6.25rem' }}
      />
    </>
  )
}
