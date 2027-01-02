import type { PlanBestSlot, PlanMember } from '@potluck/api'
import { formatDate, formatDateRange, formatTime, t } from '@potluck/i18n'
import { AvatarStack, Button, Card, ConfirmDialog, Skeleton } from '@potluck/ui'
import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { GoodToKnow, Help } from '@/features/help/help'
import { personName } from '@/features/availability/person-name'
import { joinNames } from './format'

export interface BestTimesProps {
  slots: PlanBestSlot[] | undefined
  members: PlanMember[]
  timeZone: string
  /** Whether anyone has given times yet: before that there is nothing to rank or miss. */
  answered: boolean
  /** Everyone asked has given their times: nobody is left to nudge. */
  allIn?: boolean
  canLock: boolean
  onLock: (startsAt: string) => Promise<unknown>
  /** Called with the slot being looked at, so the heatmap can outline it. */
  onPreview?: (slot: PlanBestSlot | null) => void
  avatarUrl?: (path: string | null) => string | null
  /** How "missing" names someone; first names with a guest tag by default. */
  nameOf?: (person: PlanMember | undefined) => string
}

/** Ranked suggestions from `best_slots`, with "Lock it in" for the organizer and admins. */
export function BestTimes({
  slots,
  members,
  timeZone,
  answered,
  allIn = false,
  canLock,
  onLock,
  onPreview,
  avatarUrl,
  nameOf: givenName,
}: BestTimesProps) {
  const [confirming, setConfirming] = useState<PlanBestSlot | null>(null)
  const people = members.filter((m) => !m.deleted)
  const nameOf = givenName ?? ((person: PlanMember | undefined) => personName(person, people))
  const byId = new Map(people.map((m) => [m.userId, m]))

  if (!slots) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-44" />
        <Skeleton className="h-16" />
      </div>
    )
  }

  if (!answered || slots.length === 0) {
    return (
      <Card tone="ghost" padding="roomy" className="flex flex-col gap-2">
        <p className="flex items-center gap-1.5 text-sm font-bold">
          <Sparkles aria-hidden className="size-4" />
          {t('bestTime.title')}
        </p>
        <p className="flourish text-2xl leading-tight">
          {!answered
            ? t('bestTime.noAnswers')
            : allIn
              ? t('bestTime.noneAllIn')
              : t('bestTime.none')}
        </p>
      </Card>
    )
  }

  const [top, ...rest] = slots
  const free = (slot: PlanBestSlot) =>
    people
      .filter((m) => !slot.missing.includes(m.userId))
      .map((m) => ({ id: m.userId, name: m.displayName, src: avatarUrl?.(m.avatarPath) }))
  // Closed accounts can still sit in `missing` (the server ranks every member); nobody can
  // wait on them, so they drop out here.
  const whoIsMissing = (slot: PlanBestSlot) => {
    const missing = slot.missing.filter((id) => byId.has(id))
    if (missing.length === 0) return t('bestTime.everyoneCanMake')
    const names = missing.map((id) => nameOf(byId.get(id))).filter(Boolean)
    return names.length === missing.length
      ? t('bestTime.missing', { names: joinNames(names, 2) })
      : t('bestTime.missingCount', { count: missing.length })
  }
  const preview = (slot: PlanBestSlot | null) => onPreview?.(slot)

  const lockLabel = (slot: PlanBestSlot) =>
    formatDateRange(slot.starts_at, slot.ends_at, { timeZone })

  return (
    <section aria-labelledby="best-times" className="flex flex-col gap-3">
      <h2 id="best-times" className="sr-only">
        {t('bestTime.title')}
      </h2>
      <Card
        tone="saffron"
        padding="roomy"
        className="flex flex-col gap-4 overflow-hidden"
        onPointerEnter={() => preview(top!)}
        onPointerLeave={() => preview(null)}
        onFocus={() => preview(top!)}
        onBlur={() => preview(null)}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 text-sm font-bold">
            <Sparkles aria-hidden className="size-4" />
            {t('bestTime.top')}
            <GoodToKnow
              topic="bestTimes"
              tip="bestTimes"
              align="start"
              className="ml-1 [&>button]:text-current"
            />
          </span>
          <span className="tabular text-sm font-semibold">
            {t('bestTime.score', { yes: top!.yes_count, maybe: top!.maybe_count })}
          </span>
        </div>
        <div>
          <p className="text-[2rem] leading-[1.05] font-extrabold tracking-tight text-balance">
            {formatDate(top!.starts_at, { timeZone, style: 'full' }).replace(/,? \d{4}$/, '')}
          </p>
          <p className="mt-1 tabular text-lg font-semibold">
            {formatTime(top!.starts_at, { timeZone })} - {formatTime(top!.ends_at, { timeZone })}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 [--avatar-ring:var(--pl-saffron)]">
          <div className="flex min-w-0 items-center gap-2">
            <AvatarStack
              people={free(top!)}
              max={5}
              size="sm"
              label={t('availability.freeCount', { count: free(top!).length })}
            />
            <span className="min-w-0 text-sm text-pretty">{whoIsMissing(top!)}</span>
          </div>
          {canLock && (
            <Button size="sm" variant="ink" onClick={() => setConfirming(top!)}>
              {t('events.lock')}
            </Button>
          )}
        </div>
      </Card>

      {rest.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="px-1 text-sm font-bold text-mute">{t('bestTime.others')}</h3>
          <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-card border border-line bg-card">
            {rest.map((slot) => (
              <li
                key={slot.starts_at}
                className="flex items-center gap-3 px-4 py-3"
                onPointerEnter={() => preview(slot)}
                onPointerLeave={() => preview(null)}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.9375rem] font-semibold">
                    {formatDate(slot.starts_at, { timeZone, style: 'weekday' })}
                    <span className="tabular font-medium text-mute">
                      {', '}
                      {formatTime(slot.starts_at, { timeZone })}
                    </span>
                  </p>
                  <p className="text-xs text-pretty text-mute">
                    <span className="tabular font-semibold">
                      {t('bestTime.score', { yes: slot.yes_count, maybe: slot.maybe_count })}
                    </span>
                    {'. '}
                    {whoIsMissing(slot)}
                  </p>
                </div>
                {canLock && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setConfirming(slot)}
                    onFocus={() => preview(slot)}
                    onBlur={() => preview(null)}
                    aria-label={`${t('bestTime.lockIn')}: ${lockLabel(slot)}`}
                  >
                    {t('bestTime.lockIn')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ConfirmDialog
        open={!!confirming}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t('events.lockTitle')}
        description={
          confirming ? t('events.lockConfirm', { date: lockLabel(confirming) }) : undefined
        }
        confirmLabel={t('events.lock')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        onConfirm={async () => {
          if (confirming) await onLock(confirming.starts_at)
        }}
      >
        <Help topic="lockIn" showLabel />
      </ConfirmDialog>
    </section>
  )
}
