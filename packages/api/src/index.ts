/**
 * Supabase client and TanStack Query helpers shared by web and mobile.
 * No DOM or React DOM imports.
 */
import {
  createClient,
  type SupabaseClient,
  type SupabaseClientOptions,
} from '@supabase/supabase-js'
import type { Database } from './database.types'

export type { Database, Json } from './database.types'

export type PotluckClient = SupabaseClient<Database>

export function createSupabaseClient(
  url: string,
  publishableKey: string,
  auth?: SupabaseClientOptions<'public'>['auth'],
): PotluckClient {
  return createClient<Database>(url, publishableKey, auth ? { auth } : undefined)
}

export const queryKeys = {
  all: ['potluck'] as const,
}

export * from './groups'
export * from './money'
export * from './attachments'
export * from './payments'
export * from './insights'
export * from './plans'
export * from './quick-polls'
export * from './me'
export * from './notification-prefs'
export * from './account'
export * from './calendar'
export * from './people'
export * from './transfer'
