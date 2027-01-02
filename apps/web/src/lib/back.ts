import { leaveBackEntries, pageChanged, watchBackEntries } from '@potluck/ui'
import { useRouter, type RouterHistory } from '@tanstack/react-router'

/**
 * Lets open sheets keep their own history entries (`useBackToClose`): a navigation waits until
 * those are gone, so the new page never lands on top of them. Call once, on the app's router.
 */
export function closeSheetsOnBack(history: RouterHistory) {
  watchBackEntries()
  const unsubscribe = history.subscribe(({ location, action }) => {
    if (action.type !== 'PUSH' && action.type !== 'REPLACE') return
    pageChanged(location.state.__TSR_key ?? location.href)
  })
  const unblock = history.block({
    enableBeforeUnload: false,
    blockerFn: async ({ action }) => {
      if (action === 'PUSH' || action === 'REPLACE') await leaveBackEntries()
      return false
    },
  })
  return () => {
    unsubscribe()
    unblock()
  }
}

/** Goes back one page, whatever sheet is open or just closing. */
export function useGoBack() {
  const router = useRouter()
  return () => void leaveBackEntries().then(() => router.history.back())
}
