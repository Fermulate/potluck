const key = (userId: string) => `potluck.last-group.${userId}`

/** Notes the group someone just opened, so a plan started elsewhere begins with it. */
export function rememberGroup(userId: string, groupId: string) {
  try {
    localStorage.setItem(key(userId), groupId)
  } catch {
    // Storage blocked: the first group leads instead.
  }
}

/** The group this person last opened on this device. They may have left it since. */
export function lastGroup(userId: string): string | null {
  try {
    return localStorage.getItem(key(userId))
  } catch {
    return null
  }
}
