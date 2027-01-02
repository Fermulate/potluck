export interface LoadState {
  data: unknown
  isPending: boolean
  isError: boolean
  error: unknown
  fetchStatus: 'fetching' | 'paused' | 'idle'
  refetch: () => unknown
}

const stuck = (query: LoadState) =>
  query.data === undefined && ((query.isPending && query.fetchStatus === 'paused') || query.isError)

/**
 * What keeps a screen from showing: the first of its queries that has nothing and will not get
 * it by waiting (offline, or failed). Every screen hands this to `LoadProblem` before its
 * skeleton and its "nothing here yet", or a failure passes for loading or for an empty list.
 * Trying again runs every one that is stuck. A failed refresh of data already on screen does
 * not count.
 */
export function loadProblem(...queries: LoadState[]): LoadState | undefined {
  const all = queries.filter(stuck)
  const [first] = all
  return first && { ...first, refetch: () => all.forEach((query) => void query.refetch()) }
}
