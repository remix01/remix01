import Stripe from 'stripe'
import { subscriptionService } from '@/lib/services/subscription.service'
import { stripe } from '@/lib/stripe/client'
import { syncEscrowWithPaymentIntent } from '@/lib/services/escrowSettlement'

export async function handlePaymentSucceeded(event: Stripe.Event) {
  const pi = event.data.object as Stripe.PaymentIntent
  const paymentTier = await subscriptionService.resolveTierFromPaymentIntent(pi)
  const paymentUserId = pi.metadata?.user_id || pi.metadata?.obrtnik_id || null
  const customerId = typeof pi.customer === 'string' ? pi.customer : null

  if (paymentTier && customerId) {
    await subscriptionService.updateSubscription(paymentUserId, customerId, paymentTier)
  }

  await syncEscrowPayment(event)
}

/**
 * payment_intent.amount_capturable_updated, .succeeded and .canceled.
 * Escrow payments use manual capture: the card is authorised first (that is when
 * the escrow becomes 'paid') and 'succeeded' follows only at the release.
 */
export async function syncEscrowPayment(event: Stripe.Event) {
  const pi = event.data.object as Stripe.PaymentIntent
  // The event may be an old one that is being retried
  const current = pi.metadata?.ponudba_id ? await stripe.paymentIntents.retrieve(pi.id) : pi
  const { reason } = await syncEscrowWithPaymentIntent(current, event.type)

  if (reason === 'missing_local_payment' && pi.metadata?.ponudba_id) {
    throw new Error(`[WEBHOOK] ${event.type}: escrow for ${pi.id} not saved yet, needs Stripe retry`)
  }
}
