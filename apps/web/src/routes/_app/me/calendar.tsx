import { createFileRoute } from '@tanstack/react-router'
import { CalendarCallbackPage } from '@/features/me/google-calendar'
import { textValue } from '@/lib/search'

// Google sends the browser back here after its consent page: ?code&state, or ?error.
export const Route = createFileRoute('/_app/me/calendar')({
  validateSearch: (search: Record<string, unknown>) => ({
    code: textValue(search.code),
    state: textValue(search.state),
    error: textValue(search.error),
  }),
  component: CalendarCallbackRoute,
})

function CalendarCallbackRoute() {
  const search = Route.useSearch()
  return <CalendarCallbackPage {...search} />
}
