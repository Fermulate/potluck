import { guestKeys, plansKeys } from '@potluck/api'
import { useBatchedInvalidate, useRealtime } from '@/lib/realtime'

/**
 * Live updates for one event: availability and guest answers (the heatmap), the event row (locked, cancelled),
 * RSVPs, and new comments (via the group's activity feed, since comments are not published
 * themselves). Invalidations are batched so a burst of rows refetches once. Everything is
 * refetched when the channel joins, since a change made while it was joining is never sent.
 */
export function useEventRealtime(eventId: string, groupId: string | undefined) {
  const bump = useBatchedInvalidate()
  useRealtime(
    groupId ? `plan:${eventId}` : null,
    [
      { table: 'availability', filter: `event_id=eq.${eventId}` },
      { table: 'event_guest_availability', filter: `event_id=eq.${eventId}` },
      { table: 'events', filter: `id=eq.${eventId}` },
      { table: 'event_rsvps', filter: `event_id=eq.${eventId}` },
      { table: 'activity', event: 'INSERT', filter: `group_id=eq.${groupId}` },
    ],
    (payload) => {
      switch (payload.table) {
        case 'availability':
          bump(
            plansKeys.availability(eventId),
            plansKeys.bestSlots(eventId),
            plansKeys.requests(eventId),
          )
          break
        case 'event_guest_availability':
          // A guest answered, edited or was removed: their name, slots and link usage.
          bump(
            guestKeys.slots(eventId),
            guestKeys.guests(eventId),
            guestKeys.links(eventId),
            plansKeys.bestSlots(eventId),
          )
          break
        case 'events':
          if (groupId) {
            bump(
              plansKeys.event(eventId),
              plansKeys.timelineAll(),
              plansKeys.past(),
              plansKeys.groupEvents(groupId),
            )
          }
          break
        case 'event_rsvps':
          bump(plansKeys.rsvps(eventId))
          break
        case 'activity': {
          const row = payload.new as { verb?: string; data?: { event_id?: string } }
          if (row.verb === 'comment.created' && row.data?.event_id === eventId) {
            bump(plansKeys.comments(eventId))
          }
          if (row.verb === 'availability.requested') bump(plansKeys.requests(eventId))
        }
      }
    },
    // Someone may have painted or answered while this page was still joining.
    () => {
      bump(
        plansKeys.availability(eventId),
        plansKeys.bestSlots(eventId),
        plansKeys.requests(eventId),
        guestKeys.slots(eventId),
        guestKeys.guests(eventId),
        guestKeys.links(eventId),
        plansKeys.event(eventId),
        plansKeys.rsvps(eventId),
        plansKeys.comments(eventId),
      )
    },
  )
}
