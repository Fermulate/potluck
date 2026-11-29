import { createSupabaseClient } from '@potluck/api'
import { createClient } from '@supabase/supabase-js'
import { attachAuth } from './auth'

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'http://127.0.0.1:54321'
export const supabaseKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'missing-publishable-key'

/** Where a calendar provider's consent page sends the browser back (`calendar-connect`). */
const CALENDAR_CALLBACK_PATH = '/me/calendar'

export const supabase = createSupabaseClient(supabaseUrl, supabaseKey, {
  // The calendar consent page comes back with its own `?code` and `?error`, which are not a sign
  // in. Everywhere else this is the client's own check for a sign in redirect.
  detectSessionInUrl: (url, params) =>
    url.pathname !== CALENDAR_CALLBACK_PATH &&
    Boolean(params.access_token || params.error || params.error_description || params.error_code),
})
attachAuth(supabase)

/**
 * A throwaway client that keeps its session in memory, for checking a password without
 * touching the signed-in session of this tab.
 */
export function isolatedClient() {
  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}
