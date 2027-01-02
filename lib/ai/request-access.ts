import { supabaseAdmin } from '@/lib/supabase-admin'
import type { createClient } from '@/lib/supabase/server'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type RequestAccess = 'owner' | 'craftsman' | null

/**
 * How the user is related to a povpraševanje. AI code reads the database with
 * the service role, so it must check this before it uses an id that came from
 * the browser or from the model.
 */
export async function getRequestAccess(userId: string, requestId?: string | null): Promise<RequestAccess> {
  if (!userId || !requestId || !UUID.test(requestId)) return null

  const { data: request, error } = await supabaseAdmin
    .from('povprasevanja')
    .select('narocnik_id, obrtnik_id')
    .eq('id', requestId)
    .maybeSingle()

  if (error || !request) return null
  if (request.narocnik_id === userId) return 'owner'
  if (request.obrtnik_id === userId) return 'craftsman'

  const { data: offer } = await supabaseAdmin
    .from('ponudbe')
    .select('id')
    .eq('povprasevanje_id', requestId)
    .eq('obrtnik_id', userId)
    .limit(1)
    .maybeSingle()

  return offer ? 'craftsman' : null
}

/**
 * The povpraševanje a craftsman may prepare an offer for, or null: it is open to
 * all craftsmen, or assigned to this one. Reads with the user's own session, so
 * the RLS policies decide and a foreign id never reaches the service role.
 * "Missing" and "not yours" look the same, so ids cannot be probed.
 */
export async function getRequestForCraftsman(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  requestId: unknown
) {
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return null

  const { data: request, error } = await supabase
    .from('povprasevanja')
    .select('id, obrtnik_id, status, title, description, location_city, urgency, budget_min, budget_max')
    .eq('id', requestId)
    .maybeSingle()

  if (error || !request) return null
  // RLS also lets customers see their own request and admins all of them
  return request.status === 'odprto' || request.obrtnik_id === userId ? request : null
}
