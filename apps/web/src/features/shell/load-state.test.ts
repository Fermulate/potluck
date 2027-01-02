import { describe, expect, it, vi } from 'vitest'
import { loadProblem, type LoadState } from './load-state'

const query = (over: Partial<LoadState> = {}): LoadState => ({
  data: undefined,
  isPending: false,
  isError: false,
  error: null,
  fetchStatus: 'idle',
  refetch: vi.fn(),
  ...over,
})
const failed = (error = new Error('boom')) => query({ isError: true, error })

describe('loadProblem', () => {
  it('is nothing while everything loads or has loaded', () => {
    expect(
      loadProblem(query({ isPending: true, fetchStatus: 'fetching' }), query({ data: [] })),
    ).toBeUndefined()
  })

  it('does not count a failed refresh of data on screen', () => {
    expect(loadProblem({ ...failed(), data: ['kept'] })).toBeUndefined()
  })

  it('counts waiting for a connection, but not a query that is switched off', () => {
    expect(loadProblem(query({ isPending: true, fetchStatus: 'paused' }))).toBeDefined()
    expect(loadProblem(query({ isPending: true }))).toBeUndefined()
  })

  it('tells the first failure and tries every failed one again', () => {
    const first = new Error('first')
    const queries = [query({ data: 1 }), failed(first), failed()]
    const problem = loadProblem(...queries)!
    expect(problem.error).toBe(first)
    problem.refetch()
    expect(queries.map((q) => vi.mocked(q.refetch).mock.calls.length)).toEqual([0, 1, 1])
  })
})
