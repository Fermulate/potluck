import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { GroupsPage } from '@/features/groups/groups-page'
import { prefetch } from '@/lib/prefetch'
import { booleanParam } from '@/lib/search'

export const Route = createFileRoute('/_app/groups/')({
  validateSearch: booleanParam('new'),
  loader: ({ context }) => prefetch.groups(context.queryClient, context.session.user.id),
  component: GroupsRoute,
})

function GroupsRoute() {
  const { new: asked } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const [open, setOpen] = useState(!!asked)
  const [answered, setAnswered] = useState(asked)
  if (asked !== answered) {
    setAnswered(asked)
    if (asked) setOpen(true)
  }
  // `?new=true` opens the sheet and then leaves the address, so coming back to Groups (from the
  // group just made, say) does not open it again.
  useEffect(() => {
    if (asked) void navigate({ search: {}, replace: true, resetScroll: false })
  }, [asked, navigate])
  return <GroupsPage createOpen={open} onCreateOpenChange={setOpen} />
}
