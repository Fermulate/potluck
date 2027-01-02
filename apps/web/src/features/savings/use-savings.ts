import {
  moneyKeys,
  savingsKeys,
  savingsQueries,
  setSavingsProgress,
  type SavingsGoal,
} from '@potluck/api'
import { t } from '@potluck/i18n'
import { toast } from '@potluck/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { useBatchedInvalidate, useRealtime } from '@/lib/realtime'
import { supabase } from '@/lib/supabase'
import { isReached, savingsErrorMessage } from './format'

/** How often organizers refetch goals whose progress is hidden from everyone else. */
const HIDDEN_REFRESH_MS = 30_000

/**
 * A group's savings goals, kept fresh while the screen is open. The goal row moves when settings
 * change or when progress the group may see changes; progress that is for organizers only is
 * never announced (the signal itself would reach everyone), so their screens ask again instead.
 */
export function useGroupSavings(groupId: string) {
  const bump = useBatchedInvalidate()
  const filter = `group_id=eq.${groupId}`
  const refresh = () => bump(savingsKeys.group(groupId))
  useRealtime(
    `savings:${groupId}`,
    [
      { table: 'savings_goals', filter },
      { table: 'activity', event: 'INSERT', filter },
    ],
    (payload) => {
      const verb = (payload.new as { verb?: string } | null)?.verb
      // A deleted goal, and people who join or leave, show up in the feed.
      if (payload.table === 'activity' && !/^(savings|member|event)\./.test(verb ?? '')) return
      refresh()
      // Someone new needs a name on their row, and a place in the goal form.
      if (verb?.startsWith('member.')) bump(moneyKeys.people(), moneyKeys.groupInfo(groupId))
    },
    refresh,
  )
  return useQuery({
    ...savingsQueries.group(supabase, groupId),
    refetchInterval: (query) =>
      query.state.data?.some((g) => g.isOrganizer && !g.peopleOpen && !g.totalOpen)
        ? HIDDEN_REFRESH_MS
        : false,
  })
}

export function useRefreshSavings(groupId: string) {
  const queryClient = useQueryClient()
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: savingsKeys.group(groupId) }),
    [queryClient, groupId],
  )
}

/** One toast for every update: a newer one takes the place, and the Undo, of the one before. */
const PROGRESS_TOAST = 'savings-progress'

/**
 * Saves one person's number, says how that went and offers to undo it. Answers whether it got
 * everyone together to the target. Throws when it did not save. `told` is the goal as the person
 * was shown it, which is what the server holds the save (and its undo) to: a number never lands
 * where more people can see it than they were told.
 */
export function useSaveProgress(groupId: string, goal: SavingsGoal, told: SavingsGoal) {
  const queryClient = useQueryClient()
  const refresh = useRefreshSavings(groupId)
  return useCallback(
    async (input: { saved: number; previous: number; userId?: string; message: string }) => {
      await setSavingsProgress(supabase, told, input.saved, input.userId)
      await refresh()
      // Whether that got everyone there is for the goal itself to say: a percent goal's average
      // cannot be worked out from here when other people's numbers are hidden.
      const after = queryClient
        .getQueryData<SavingsGoal[]>(savingsKeys.group(groupId))
        ?.find((g) => g.id === goal.id)
      const together = !isReached(goal) && !!after && isReached(after)
      toast.success(together ? t('savings.total.reached') : input.message, {
        id: PROGRESS_TOAST,
        duration: 8000,
        action: {
          label: t('common.undo'),
          onClick: () => {
            setSavingsProgress(supabase, told, input.previous, input.userId)
              .then(() => {
                toast(t('savings.update.undone'), { id: PROGRESS_TOAST, action: undefined })
                return refresh()
              })
              .catch((error: unknown) => toast.error(savingsErrorMessage(error)))
          },
        },
      })
      return { together }
    },
    [goal, told, groupId, queryClient, refresh],
  )
}

/**
 * A key that changes each time a sheet opens, so its form starts from the current data instead
 * of whatever was typed last time.
 */
export function useOpenCount(open: boolean): number {
  const [state, setState] = useState({ open, count: 0 })
  if (state.open !== open) setState({ open, count: state.count + (open ? 1 : 0) })
  return state.count
}
