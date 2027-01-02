import { useEffect, useSyncExternalStore } from 'react'

let note: string | null = null
const listeners = new Set<() => void>()

function set(next: string | null) {
  note = next
  for (const listener of listeners) listener()
}

/**
 * While this screen is up and `text` is set, the offline banner says it instead of its usual
 * line: what being offline means right here, in the one notice there is.
 */
export function useOfflineNote(text: string | null) {
  useEffect(() => {
    if (!text) return
    set(text)
    return () => set(null)
  }, [text])
}

/** What the banner should say instead of its usual line, if anything. */
export function useCurrentOfflineNote(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => note,
    () => null,
  )
}
