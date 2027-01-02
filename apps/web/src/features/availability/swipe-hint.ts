const KEY = 'potluck.grid-swiped'

/** Whether this device has swiped an availability grid before, so the hint is no news. */
export function swipeKnown(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function rememberSwipe() {
  try {
    localStorage.setItem(KEY, '1')
  } catch {
    // Storage blocked: the hint comes back on the next visit.
  }
}
