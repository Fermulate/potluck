import { groupKeys, myBlocksQueryOptions, peopleKeys, unblockUser } from '@potluck/api'
import { t } from '@potluck/i18n'
import { Avatar, Button, MoreOptions, Skeleton, toast } from '@potluck/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useUserId } from '@/lib/auth'
import { errorMessage } from '@/lib/errors'
import { avatarSrc } from '@/lib/queries'
import { supabase } from '@/lib/supabase'
import { LoadProblem } from '@/features/shell/load-problem'
import { loadProblem, loadProblemText } from '@/features/shell/load-state'

/** Blocked people on the Me page, each with Unblock. Mounted on its own line in `me-page.tsx`. */
export function BlockedPeopleSection() {
  const userId = useUserId()
  const queryClient = useQueryClient()
  const blocks = useQuery(myBlocksQueryOptions(supabase, userId))
  const [busy, setBusy] = useState<string | null>(null)

  async function unblock(id: string, name: string) {
    setBusy(id)
    try {
      await unblockUser(supabase, userId, id)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: peopleKeys.blocks(userId) }),
        queryClient.invalidateQueries({ queryKey: groupKeys.friends(userId) }),
        queryClient.invalidateQueries({ queryKey: peopleKeys.canSplit(id) }),
      ])
      toast.success(t('people.blocked.unblocked', { name }))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  const problem = loadProblem(blocks)
  return (
    <section aria-label={t('settings.privacy.blocked')}>
      <MoreOptions
        label={t('settings.privacy.blocked')}
        summary={
          problem
            ? loadProblemText(problem)
            : !blocks.data
              ? t('common.loading')
              : blocks.data.length > 0
                ? t('settings.privacy.blockedCount', { count: blocks.data.length })
                : t('settings.privacy.noneBlocked')
        }
      >
        {problem ? (
          <LoadProblem inline query={problem} />
        ) : blocks.isPending ? (
          <Skeleton className="h-12" />
        ) : !blocks.data?.length ? null : (
          <ul className="grid gap-1">
            {blocks.data.map((person) => (
              <li key={person.user_id} className="flex items-center gap-3 py-1.5">
                <Avatar
                  name={person.display_name}
                  seed={person.user_id}
                  src={avatarSrc(person.avatar_path)}
                  size="sm"
                />
                <span className="min-w-0 flex-1 truncate font-semibold">{person.display_name}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={busy === person.user_id}
                  aria-label={t('people.blocked.unblockName', { name: person.display_name })}
                  onClick={() => void unblock(person.user_id, person.display_name)}
                >
                  {t('settings.privacy.unblock')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-mute">{t('people.blocked.hint')}</p>
      </MoreOptions>
    </section>
  )
}
