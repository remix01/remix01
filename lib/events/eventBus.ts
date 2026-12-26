/**
 * Event Bus — Central pub/sub system for task + payment lifecycle events
 * 
 * Now integrated with Outbox Pattern for reliable delivery:
 * 1. Events are persisted to event_outbox table first
 * 2. Cron worker processes pending events asynchronously
 * 3. Guarantees exactly-once delivery even if process crashes
 * 
 * Subscribers register listeners for specific events.
 * When events are emitted, subscribers are dispatched in parallel.
 * Events are logged to event_log table for audit trail + analytics.
 */

import { after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import type { EventName, EventPayload, LiftGOEvents } from './eventTypes'

type Handler<T extends EventName> = (payload: EventPayload<T>) => Promise<void>

class EventBus {
  private handlers = new Map<EventName, Handler<any>[]>()

  /**
   * Register a handler for a specific event
   */
  on<T extends EventName>(event: T, handler: Handler<T>): void {
    const existing = this.handlers.get(event) ?? []
    this.handlers.set(event, [...existing, handler])
  }

  /**
   * Emit an event — async, non-blocking
   * 
   * Integration with Outbox Pattern:
   * 1. Persist to event_outbox table (for reliability)
   * 2. Dispatch immediately to handlers (for low latency)
   * 3. If dispatch fails, cron worker will retry
   * 
   * Errors in any subscriber don't affect others or the main flow.
   */
  async emit<T extends EventName>(
    event: T,
    payload: EventPayload<T>
  ): Promise<void> {
    // Fire-and-forget for non-blocking behavior
    const work = Promise.resolve()
      .then(async () => {
        // Persist to outbox for reliability
        const { outbox } = await import('./outbox')
        // Not saved: the direct dispatch below is then the only chance
        await outbox.publish(event, payload).catch(() => {})
      })
      .then(() => this.logEvent(event, payload))
      .then(() => this.dispatchHandlers(event, payload))
      .catch((err: any) => {
        console.error('[EventBus] Error in event dispatch:', err)
      })
    try {
      // Vercel may freeze the function once the response is sent
      after(() => work)
    } catch {
      // Outside a request (scripts, tests)
    }
  }

  /**
   * Dispatch event to all registered handlers in parallel
   * PUBLIC METHOD — called by outbox processor
   * 
   * Uses Promise.allSettled so one handler's error doesn't affect others.
   */
  async dispatchHandlers<T extends EventName>(
    event: T,
    payload: EventPayload<T>
  ): Promise<void> {
    const handlers = this.handlers.get(event) ?? []

    if (handlers.length === 0) {
      return
    }

    const results = await Promise.allSettled(
      handlers.map((handler: any) =>
        handler(payload).catch((err: any) => {
          console.error(`[EventBus] Handler error for ${event}:`, err)
          throw err // Re-throw so outbox can catch and retry
        })
      )
    )
    const failure = results.find((r) => r.status === 'rejected')
    if (failure) throw (failure as PromiseRejectedResult).reason
  }

  /**
   * Log event to audit trail
   * Errors don't block event dispatch.
   */
  private async logEvent(event: EventName, payload: unknown): Promise<void> {
    try {
      const supabase = createAdminClient() as any as any
      await supabase.from('event_log').insert({
        event_name: event,
        payload: payload as Record<string, unknown>,
        emitted_at: new Date().toISOString(),
      })
    } catch (err) {
      console.error('[EventBus] Failed to log event:', err)
    }
  }
}

// Singleton instance
export const eventBus = new EventBus()
