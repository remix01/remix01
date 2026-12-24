import { supabaseAdmin } from '@/lib/supabase-admin'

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
