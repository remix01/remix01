import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { constructStripeEvent } from '@/lib/stripe'
import { assertEnv } from '@/lib/env'
import { fail, ok } from '@/lib/http/response'
import { stripeWebhookHandlers } from '@/lib/stripe/handlers'
import { claimStripeEventProcessing, completeStripeEvent, failStripeEvent } from '@/lib/stripe/eventProcessing'

export const maxDuration = 30

export async function POST(request: NextRequest) {
  try {
    assertEnv()
  } catch (err) {
    // 5xx makes Stripe deliver the event again once the configuration is fixed
    console.error('[WEBHOOK] Configuration error:', err)
    return fail('Configuration error', 500)
  }

  const rawBody = Buffer.from(await request.arrayBuffer())
  const sig = request.headers.get('stripe-signature')

  if (!sig) {
    return fail('Manjka stripe-signature')
  }

  let event: Stripe.Event
  try {
    event = constructStripeEvent(rawBody, sig)
  } catch (err) {
    // Only the message: the error object holds the whole event with its client secret
    console.error('[WEBHOOK] Signature fail:', err instanceof Error ? err.message : 'unknown')
    return fail('Neveljaven podpis')
  }

  const acceptedTypes = new Set(Object.keys(stripeWebhookHandlers))
  if (!acceptedTypes.has(event.type)) {
    console.info('[WEBHOOK] Ignoring unsupported Stripe event type', {
      stripeEventId: event.id,
      eventType: event.type,
      livemode: event.livemode,
    })
    return ok({ received: true, ignored: true })
  }

  // Anything but 2xx makes Stripe retry (for up to three days). So 2xx is
  // returned only for events that are recorded as completed.
  try {
    const claim = await claimStripeEventProcessing(event.id, event.type)
    if (claim === 'completed') {
      console.info('[WEBHOOK] Duplicate Stripe event skipped', { stripeEventId: event.id, eventType: event.type })
      return ok({ received: true, skipped: true })
    }
    if (claim === 'in_progress') {
      return fail('Event is being processed', 409)
    }
  } catch (err) {
    console.error('[WEBHOOK] Claim failed', { stripeEventId: event.id, error: String(err) })
    return fail('Processing error', 500)
  }

  try {
    const handler = stripeWebhookHandlers[event.type]
    await handler(event)
    await completeStripeEvent(event.id)

    console.info('[WEBHOOK] Stripe event processed', {
      stripeEventId: event.id,
      eventType: event.type,
      livemode: event.livemode,
    })
    return ok({ received: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[WEBHOOK PROCESS]', { stripeEventId: event.id, eventType: event.type, error: message })
    await failStripeEvent(event.id, message).catch((failErr) => {
      // Still 'processing': a later retry takes it over once the claim is stale
      console.error('[WEBHOOK] Failure not recorded', { stripeEventId: event.id, error: String(failErr) })
    })
    return fail('Processing error', 500)
  }
}
