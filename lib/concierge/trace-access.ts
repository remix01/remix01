import 'server-only'

import { createClient } from '@/lib/supabase/server'
import { getExplorationTrace, type ExplorationEvent } from './trace'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Loads a trace the caller may see, or null (callers answer 404 either way, so
 * the existence of someone else's trace is not revealed).
 * Signed-in traces: owner only. Guest traces: whoever holds the random requestId.
 */
export async function getAuthorizedTrace(requestId: string): Promise<ExplorationEvent[] | null> {
  if (!UUID.test(requestId)) return null

  const trace = await getExplorationTrace(requestId)
  if (trace.length === 0) return null

  const owners = new Set(trace.map((e) => e.payload.user_id).filter(Boolean))
  if (owners.size > 0) {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user || owners.size !== 1 || !owners.has(user.id)) return null
  }

  return trace.map((event) => {
    const { user_id: _owner, ...payload } = event.payload
    return { ...event, payload }
  })
}
