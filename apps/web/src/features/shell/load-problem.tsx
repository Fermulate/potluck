import { t } from '@potluck/i18n'
import { Button, EmptyState } from '@potluck/ui'
import { RotateCw } from 'lucide-react'
import { errorMessage } from '@/lib/errors'
import type { LoadState } from './load-state'

/**
 * Shown instead of an endless skeleton when data cannot load: the offline line (the query runs
 * again by itself once the connection is back) or the error, with a retry.
 * `inline` is one line, for a part of a screen whose rest did load.
 */
export function LoadProblem({ query, inline = false }: { query: LoadState; inline?: boolean }) {
  const offline = query.isPending && query.fetchStatus === 'paused'
  const message = offline ? t('errors.network') : errorMessage(query.error)
  const retry = (
    <Button
      variant="secondary"
      size={inline ? 'sm' : 'md'}
      leadingIcon={<RotateCw />}
      loading={query.fetchStatus === 'fetching'}
      onClick={() => void query.refetch()}
    >
      {t('common.retry')}
    </Button>
  )
  if (inline) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="min-w-0 text-mute">{message}</p>
        {retry}
      </div>
    )
  }
  return (
    <div role="alert">
      <EmptyState illustration={offline ? '📡' : '🧯'} title={message} action={retry} />
    </div>
  )
}
