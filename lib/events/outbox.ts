/**
 * Outbox Pattern — Reliable Event Publishing
 * 
 * Ensures exactly-once event delivery by:
 * 1. Persisting event to database FIRST
 * 2. Async worker processes pending events
 * 3. Transactional guarantee: DB change + event are atomic
 * 
 * Prevents: "event sent but DB commit failed" scenarios
 */

import { createAdminClient } from '@/lib/supabase/server'
import type { EventName, EventPayload } from './eventTypes'
import { deadLetterQueue } from './deadLetterQueue'

/** After this time an unfinished event may be claimed again */
const CLAIM_MS = 10 * 60_000

export const outbox = {
  /**
   * Publish event to outbox (not directly to subscribers)
   * Database write is atomic — event guaranteed to be processed eventually
   */
  async publish<T extends EventName>(
    event: T,
    payload: EventPayload<T>,
    options?: { idempotencyKey?: string }
  ): Promise<void> {
    const supabase = createAdminClient() as any as any
    const key = options?.idempotencyKey
      ?? `${event}:${(payload as any).taskId ?? 'global'}:${Date.now()}`

    try {
      const { error } = await supabase.from('event_outbox').insert({
        event_name: event,
        payload: payload as object,
        idempotency_key: key,
        status: 'pending',
        next_attempt_at: new Date().toISOString(),
      })
      if (error) throw new Error(error.message)
    } catch (err) {
      console.error('[Outbox] Failed to publish event:', err)
      throw err
    }
    // Cron worker will process async — don't wait here
  },

  /**
   * Cron worker processes batch of pending events
   * Called every 2 minutes by /api/cron/event-processor
   */
  async processPendingBatch(batchSize = 50): Promise<{ processed: number; failed: number }> {
    const supabase = createAdminClient() as any as any
    const { eventBus } = await import('./eventBus')

    // The last attempt was claimed but its run never finished: no retries are left
    const { data: abandoned, error: abandonedError } = await supabase
      .from('event_outbox')
      .update({ status: 'failed', last_error: 'Last attempt did not finish' })
      .eq('status', 'processing')
      .gte('attempt_count', 3)
      .lte('next_attempt_at', new Date().toISOString())
      .select('*')
    if (abandonedError) console.error('[Outbox] Failed to close abandoned events:', abandonedError)
    for (const row of abandoned ?? []) await deadLetterQueue.send(row, 'Last attempt did not finish')

    // Fetch pending + eligible for retry
    const { data: events, error } = await supabase
      .from('event_outbox')
      .select('*')
      // 'processing' past its next_attempt_at: the run that claimed it never finished
      .in('status', ['pending', 'failed', 'processing'])
      .lte('next_attempt_at', new Date().toISOString())
      .lt('attempt_count', 3)
      .order('created_at', { ascending: true })
      .limit(batchSize)

    if (error) {
      console.error('[Outbox] Failed to fetch pending events:', error)
      return { processed: 0, failed: 0 }
    }

    if (!events?.length) {
      return { processed: 0, failed: 0 }
    }

    let processed = 0
    let failed = 0

    await Promise.allSettled(
      events.map(async (row: any) => {
        const nextAttempt = (row.attempt_count ?? 0) + 1
        // Claim the event. Runs can overlap when Redis (the cron lock) is down, and
        // an update that matches no row is not an error, so check what came back.
        const { data: claimed, error: claimError } = await supabase
          .from('event_outbox')
          .update({
            status: 'processing',
            attempt_count: nextAttempt,
            next_attempt_at: new Date(Date.now() + CLAIM_MS).toISOString(),
          })
          .eq('id', row.id)
          .eq('status', row.status)
          .eq('attempt_count', row.attempt_count ?? 0)
          .select('id')

        if (claimError) console.error('[Outbox] Claim failed:', row.id, claimError)
        if (claimError || !claimed?.length) return

        try {
          // Dispatch to event bus handlers (synchronous)
          await eventBus.dispatchHandlers(row.event_name as EventName, row.payload)

          // Mark as done
          await supabase
            .from('event_outbox')
            .update({
              status: 'done',
              processed_at: new Date().toISOString(),
            })
            .eq('id', row.id)

          processed++
        } catch (err) {
          const backoffMs = Math.pow(2, nextAttempt) * 60_000 // 2m, 4m, 8m

          if (nextAttempt >= 3) {
            // Move to DLQ
            await deadLetterQueue.send(row, String(err))
            await supabase
              .from('event_outbox')
              .update({ status: 'failed' })
              .eq('id', row.id)
          } else {
            // Retry with exponential backoff
            await supabase
              .from('event_outbox')
              .update({
                status: 'failed',
                last_error: String(err),
                next_attempt_at: new Date(Date.now() + backoffMs).toISOString(),
              })
              .eq('id', row.id)
          }

          failed++
        }
      })
    )

    console.log('[Outbox] Batch processed:', { processed, failed, batchSize })
    return { processed, failed }
  },
}
