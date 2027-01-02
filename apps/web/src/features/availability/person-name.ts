import type { PlanMember } from '@potluck/api'
import { shortName } from '@potluck/core'
import { t } from '@potluck/i18n'

/**
 * First name, told apart from others in `among` with the same one, and tagged when the person
 * answered through a guest link ("Ana (guest)").
 */
export function personName(person: PlanMember | undefined, among: readonly PlanMember[]): string {
  if (!person) return ''
  const name = shortName(
    { id: person.userId, name: person.displayName },
    among.map((m) => ({ id: m.userId, name: m.displayName })),
  )
  return person.guest && name ? t('guests.nameWithTag', { name }) : name
}
