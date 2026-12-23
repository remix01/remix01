import 'server-only'

import { supabaseAdmin } from '@/lib/supabase-admin'
import { isFlagOn } from './flags'

export interface ExplorationEvent {
  id: string
  request_id: string
  event_type: string
  payload: Record<string, unknown>
  created_at: string
}

// Upper bound on what tracing may add to a request when the database is slow.
const WRITE_TIMEOUT_MS = 1_500

// exploration_events is not in the generated types until its migration is applied.
function events() {
  return (supabaseAdmin as any).from('exploration_events')
}

/**
 * Records one step. Never throws and does nothing unless CONCIERGE_TRACE_ENABLED.
 * Do not put the customer's message or contact details in the payload.
 */
export async function logExplorationEvent(
  requestId: string,
  eventType: string,
  payload: Record<string, unknown> = {}
): Promise<void> {
  if (!isFlagOn('CONCIERGE_TRACE_ENABLED')) return
  try {
    const { error } = await events()
      .insert({ request_id: requestId, event_type: eventType, payload })
      .abortSignal(AbortSignal.timeout(WRITE_TIMEOUT_MS))
    if (error) console.warn('[concierge/trace] write failed:', error.code ?? 'unknown')
  } catch (err) {
    console.warn('[concierge/trace] write failed:', err instanceof Error ? err.name : 'unknown')
  }
}

export async function getExplorationTrace(requestId: string): Promise<ExplorationEvent[]> {
  const { data, error } = await events()
    .select('id, request_id, event_type, payload, created_at')
    .eq('request_id', requestId)
    .order('created_at', { ascending: true })
  if (error) throw new Error(`exploration trace read failed: ${error.code ?? 'unknown'}`)
  return data ?? []
}
