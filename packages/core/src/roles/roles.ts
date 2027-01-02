/** Matches the `group_role` enum. */
export type GroupRole = 'owner' | 'admin' | 'member'

/** Context each action needs. `undefined` means the action takes no context. */
export interface ActionContext {
  'expense.create': undefined
  /** `isOwn`: the viewer created (or paid) the expense. */
  'expense.edit': { isOwn: boolean }
  'expense.delete': { isOwn: boolean }
  /** `isParty`: the viewer paid, was paid, or recorded the payment. */
  'settlement.delete': { isParty: boolean }
  'settlement.edit': { isParty: boolean }
  'settlement.restore': { isParty: boolean }
  /** `isParty`: the viewer is the payer or the person paid. Between two others: owners and admins. */
  'settlement.record': { isParty: boolean }
  'availability.set': undefined
  'availability.request': undefined
  'rsvp.set': undefined
  'comment.create': undefined
  'event.create': undefined
  'event.edit': { isCreator: boolean }
  'event.lock': { isCreator: boolean }
  'event.cancel': { isCreator: boolean }
  'guestLink.create': undefined
  /** `isCreator`: the viewer made the link or organizes the plan. */
  'guestLink.revoke': { isCreator: boolean }
  /** `isCreator`: the viewer organizes the plan. */
  'guest.remove': { isCreator: boolean }
  /** `inviteRole`: the role the invite grants. Only the owner may mint admin invites. */
  'invite.create': { membersCanInvite: boolean; inviteRole: 'admin' | 'member' }
  'member.remove': { targetRole: GroupRole; targetNetCents: number }
  'member.changeRole': { targetRole: GroupRole; newRole: GroupRole }
  /** Adding someone not on Potluck yet (`add_placeholder_member`): whoever may invite. */
  'placeholder.add': { membersCanInvite: boolean }
  /**
   * Renaming a placeholder (`update_placeholder` without an email). `isCreator`: the viewer added
   * them. Its email is narrower (whoever added them or an admin); any member may remind.
   */
  'placeholder.edit': { membersCanInvite: boolean; isCreator: boolean }
  /** `remove_placeholder`: admins or whoever added them, once settled. */
  'placeholder.remove': { netCents: number; isCreator: boolean }
  'group.edit': undefined
  'group.delete': undefined
  /** Bringing a deleted group back within 30 days (`restore_group`). */
  'group.restore': undefined
  /** Editing the shared notes (`save_group_whiteboard`). */
  'group.notes': undefined
  'group.transferOwnership': undefined
  'group.leave': { netCents: number }
}

export type Action = keyof ActionContext

type ContextArgs<A extends Action> = ActionContext[A] extends undefined ? [] : [ActionContext[A]]

const isManager = (role: GroupRole) => role === 'owner' || role === 'admin'

type Rule<A extends Action> = (role: GroupRole, ctx: ActionContext[A]) => boolean
const anyone = () => true

const RULES: { [A in Action]: Rule<A> } = {
  'expense.create': anyone,
  'expense.edit': (role, { isOwn }) => isOwn || isManager(role),
  'expense.delete': (role, { isOwn }) => isOwn || isManager(role),
  'settlement.delete': (role, { isParty }) => isParty || isManager(role),
  'settlement.edit': (role, { isParty }) => isParty || isManager(role),
  'settlement.restore': (role, { isParty }) => isParty || isManager(role),
  'settlement.record': (role, { isParty }) => isParty || isManager(role),
  'availability.set': anyone,
  'availability.request': anyone,
  'rsvp.set': anyone,
  'comment.create': anyone,
  'event.create': anyone,
  'event.edit': (role, { isCreator }) => isCreator || isManager(role),
  'event.lock': (role, { isCreator }) => isCreator || isManager(role),
  'event.cancel': (role, { isCreator }) => isCreator || isManager(role),
  'guestLink.create': anyone,
  'guestLink.revoke': (role, { isCreator }) => isCreator || isManager(role),
  'guest.remove': (role, { isCreator }) => isCreator || isManager(role),
  'invite.create': (role, { membersCanInvite, inviteRole }) =>
    inviteRole === 'admin' ? role === 'owner' : isManager(role) || membersCanInvite,
  'member.remove': (role, { targetRole, targetNetCents }) =>
    targetNetCents === 0 &&
    ((role === 'owner' && targetRole !== 'owner') || (role === 'admin' && targetRole === 'member')),
  'member.changeRole': (role, { targetRole, newRole }) =>
    newRole !== 'owner' &&
    newRole !== targetRole &&
    ((role === 'owner' && targetRole !== 'owner') || (role === 'admin' && targetRole === 'member')),
  'placeholder.add': (role, { membersCanInvite }) => isManager(role) || membersCanInvite,
  'placeholder.edit': (role, { membersCanInvite, isCreator }) =>
    isCreator || isManager(role) || membersCanInvite,
  'placeholder.remove': (role, { netCents, isCreator }) =>
    netCents === 0 && (isCreator || isManager(role)),
  'group.edit': isManager,
  'group.delete': (role) => role === 'owner',
  'group.restore': anyone,
  'group.notes': anyone,
  'group.transferOwnership': (role) => role === 'owner',
  // The owner has to transfer ownership before leaving.
  'group.leave': (role, { netCents }) => role !== 'owner' && netCents === 0,
}

/**
 * Whether a member with `role` may perform `action`, mirroring the role matrix in
 * docs/architecture.md. For showing and hiding controls only: RLS and the RPCs enforce the
 * same rules on the server. A null role (not a member) can do nothing.
 */
export function can<A extends Action>(
  role: GroupRole | null | undefined,
  action: A,
  ...[ctx]: ContextArgs<A>
): boolean {
  if (!role) return false
  return (RULES[action] as Rule<A>)(role, ctx as ActionContext[A])
}
