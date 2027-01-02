import { linkMemory } from '@/lib/link-memory'

const DAY = 24 * 60 * 60 * 1000

const chosen = linkMemory<{ at: number }>('potluck.joining', (stored) => {
  const at = (stored as { at?: unknown } | null)?.at
  return typeof at === 'number' ? { at } : null
})

/**
 * Notes that someone saw this group's invite and chose to sign up to join it. The sign-up address
 * carries the invite too, but anyone can write one of those: only this says the person was asked.
 * Kept in the browser, since confirming an email opens another tab.
 */
export function rememberInvite(code: string) {
  chosen.write(code, { at: Date.now() })
}

/** Whether `rememberInvite` was called for this code in this browser within a day. Asks once. */
export function takeInvite(code: string): boolean {
  const seen = chosen.read(code)
  chosen.forget(code)
  return !!seen && Date.now() - seen.at < DAY
}
