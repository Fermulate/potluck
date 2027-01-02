import { MutationCache, onlineManager, QueryCache, QueryClient } from '@tanstack/react-query'
import { askForSecondFactor, endEndedSession } from './auth'
import { errorCode, isNotFoundError } from './errors'

const MAX_RETRIES = 3

/** The database refuses a token whose session was signed out elsewhere (`private.check_request`). */
export function isSessionEnded(error: unknown): boolean {
  return errorCode(error) === 'session_ended'
}

/** Two-step sign in was turned on elsewhere, and this session still owes its code. */
function owesSecondFactor(error: unknown): boolean {
  return errorCode(error) === 'mfa_required'
}

/** Retry flaky failures, but show a missing thing at once instead of after three backoffs. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return (
    failureCount < MAX_RETRIES &&
    !isNotFoundError(error) &&
    !isSessionEnded(error) &&
    !owesSecondFactor(error)
  )
}

/**
 * Any read or write that finds the session ended signs this device out; one refused until the
 * second step is done sends it to the code screen.
 */
function onError(error: unknown) {
  if (isSessionEnded(error)) void endEndedSession()
  if (owesSecondFactor(error)) {
    void askForSecondFactor()
      .then((done) => {
        if (!done) return
        // Only the token was old: what it was refused can be read now.
        void queryClient.invalidateQueries({ predicate: (query) => query.state.status === 'error' })
      })
      .catch(() => undefined)
  }
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: { staleTime: 30_000, retry: shouldRetry },
  },
})

// React Query assumes it starts online and only learns otherwise from the next offline event.
// Opening the app with no connection should pause queries and saves from the start, the same
// as `useOnline()` reads it.
if (typeof navigator !== 'undefined') onlineManager.setOnline(navigator.onLine)
