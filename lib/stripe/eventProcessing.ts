import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Processing record of every Stripe event, in event_processing_log:
 *
 *   processing → completed            handled, later deliveries are skipped
 *   processing → failed → processing  Stripe's retry takes it over
 *   processing (stale) → processing   the function died; the next delivery takes over
 */

export type StripeEventClaim = 'claimed' | 'completed' | 'in_progress'

// Well above the route's maxDuration (30 s), so a live handler never loses its claim
const STALE_CLAIM_MS = 5 * 60 * 1000

const keyFor = (eventId: string) => `stripe_event:${eventId}`

export async function claimStripeEventProcessing(eventId: string, eventType: string): Promise<StripeEventClaim> {
  const key = keyFor(eventId)
  const now = new Date()

  const { error } = await supabaseAdmin.from('event_processing_log').insert({
    idempotency_key: key,
    consumer: 'stripe_webhook',
    event_name: eventType,
    entity_id: eventId,
    status: 'processing',
    attempts: 1,
    claimed_at: now.toISOString(),
    processed_at: null,
  })

  if (!error) return 'claimed'
  if (error.code !== '23505') {
    throw new Error(`[WEBHOOK] Failed to claim Stripe event processing: ${error.message}`)
  }

  const { data: existing, error: readError } = await supabaseAdmin
    .from('event_processing_log')
    .select('status, attempts, claimed_at')
    .eq('idempotency_key', key)
    .maybeSingle()

  if (readError || !existing) {
    throw new Error(`[WEBHOOK] Failed to read Stripe event claim: ${readError?.message ?? 'row disappeared'}`)
  }
  if (existing.status === 'completed') return 'completed'

  const stale = !existing.claimed_at || now.getTime() - new Date(existing.claimed_at).getTime() > STALE_CLAIM_MS
  if (existing.status === 'processing' && !stale) return 'in_progress'

  // `attempts` changes with every claim, so only one of several parallel deliveries wins
  const { data: reclaimed, error: reclaimError } = await supabaseAdmin
    .from('event_processing_log')
    .update({ status: 'processing', attempts: existing.attempts + 1, claimed_at: now.toISOString() })
    .eq('idempotency_key', key)
    .eq('status', existing.status)
    .eq('attempts', existing.attempts)
    .select('id')

  if (reclaimError) {
    throw new Error(`[WEBHOOK] Failed to reclaim Stripe event: ${reclaimError.message}`)
  }
  return reclaimed?.length ? 'claimed' : 'in_progress'
}

/**
 * Throws when it cannot be saved. The event is then retried, which the handlers
 * tolerate, instead of being recorded as something it is not.
 */
export async function completeStripeEvent(eventId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from('event_processing_log')
    .update({ status: 'completed', processed_at: new Date().toISOString(), last_error: null })
    .eq('idempotency_key', keyFor(eventId))

  if (error) throw new Error(`[WEBHOOK] Failed to complete Stripe event: ${error.message}`)
}

/** Records the failure and lets the next delivery of the event claim it again. */
export async function failStripeEvent(eventId: string, reason: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from('event_processing_log')
    .update({ status: 'failed', failed_at: new Date().toISOString(), last_error: reason.slice(0, 1000) })
    .eq('idempotency_key', keyFor(eventId))
    .eq('status', 'processing')

  if (error) throw new Error(`[WEBHOOK] Failed to record Stripe event failure: ${error.message}`)
}
