import { moneyQueries, type Debt, type MoneyGroup } from '@potluck/api'
import { pairwiseDebts } from '@potluck/core'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import { toBalanceExpense } from '@/features/expenses/expense-math'
import { loadProblem, type LoadState } from '@/features/shell/load-state'

/**
 * Who owes whom in the group currency: the server's simplified set when the group simplifies
 * debts, otherwise every pair netted on its own. `debts` is undefined while loading, and `problem`
 * says why it will stay that way.
 */
export function useDebts(
  groupId: string,
  group: Pick<MoneyGroup, 'currency' | 'simplify_debts'> | undefined,
): { debts: Debt[] | undefined; problem: LoadState | undefined } {
  const simplify = group?.simplify_debts ?? true
  const simplified = useQuery({
    ...moneyQueries.simplified(supabase, groupId),
    enabled: !!group && simplify,
  })
  // The whole ledger is only needed to net pairs by hand; the server simplifies on its own.
  const expenses = useQuery({ ...moneyQueries.expenses(supabase, groupId), enabled: !simplify })
  const settlements = useQuery({
    ...moneyQueries.settlements(supabase, groupId),
    enabled: !simplify,
  })
  const pairwise = useMemo(() => {
    if (!group || simplify || !expenses.data || !settlements.data) return undefined
    return pairwiseDebts(
      expenses.data.map(toBalanceExpense),
      settlements.data.map((s) => ({
        fromUser: s.from_user,
        toUser: s.to_user,
        amountCents: s.amount_cents,
        currency: s.currency,
        fxRate: s.fx_rate,
      })),
      { groupCurrency: group.currency },
    ).map<Debt>((d) => ({ from_user: d.fromUser, to_user: d.toUser, amount_cents: d.amountCents }))
  }, [group, simplify, expenses.data, settlements.data])
  return simplify
    ? { debts: simplified.data, problem: loadProblem(simplified) }
    : { debts: pairwise, problem: loadProblem(expenses, settlements) }
}
