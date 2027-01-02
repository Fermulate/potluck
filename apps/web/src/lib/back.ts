import { leaveBackEntries, watchBackEntries } from '@potluck/ui'
import { useRouter, type RouterHistory } from '@tanstack/react-router'

/**
 * Lets open sheets keep their own history entries (`useBackToClose`): a navigation waits until
 * those are gone, so the new page never lands on top of them. Call once, on the app's router.
 */
export function closeSheetsOnBack(history: RouterHistory) {
  watchBackEntries()
  return history.block({
    enableBeforeUnload: false,
    blockerFn: async ({ action }) => {
      if (action === 'PUSH' || action === 'REPLACE') await leaveBackEntries()
      return false
    },
  })
}

/** Goes back one page, whatever sheet is open or just closing. */
export function useGoBack() {
  const router = useRouter()
  return () => void leaveBackEntries().then(() => router.history.back())
}
