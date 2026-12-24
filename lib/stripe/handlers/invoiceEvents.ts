import Stripe from 'stripe'
import { stripe as stripeProxy } from '@/lib/stripe'
import { subscriptionService } from '@/lib/services/subscription.service'

function subscriptionIdOf(invoice: Stripe.Invoice): string | null {
  // Newer API versions moved the field under parent.subscription_details
  const raw = (invoice as any).subscription ?? invoice.parent?.subscription_details?.subscription ?? null
  return typeof raw === 'string' ? raw : raw?.id ?? null
}

export async function handleInvoicePaymentSucceeded(event: Stripe.Event) {
  const invoice = event.data.object as Stripe.Invoice
  const customerId = typeof invoice.customer === 'string' ? invoice.customer : null
  const subscriptionId = subscriptionIdOf(invoice)
  if (!customerId) {
    throw new Error('[WEBHOOK] invoice.payment_succeeded missing customer ID')
  }

  if (subscriptionId) {
    // A late retry must not bring back a plan that has been cancelled or changed since
    const subscription = await stripeProxy.subscriptions.retrieve(subscriptionId)
    const active = subscription.status === 'active' || subscription.status === 'trialing'
    const currentTier = active
      ? subscriptionService.tierFromPriceId(subscription.items.data[0]?.price.id ?? '')
      : 'start'
    await subscriptionService.updateSubscription(null, customerId, currentTier, subscriptionId)
    return
  }

  const rawPrice = invoice.lines.data[0]?.pricing?.price_details?.price
  const priceId = typeof rawPrice === 'string' ? rawPrice : rawPrice?.id ?? ''
  const tier = subscriptionService.tierFromPriceId(priceId)
  await subscriptionService.updateSubscription(null, customerId, tier, subscriptionId ?? undefined)
}

export async function handleInvoicePaymentFailed(event: Stripe.Event) {
  const invoice = event.data.object as Stripe.Invoice
  const customerId = typeof invoice.customer === 'string' ? invoice.customer : null
  const subscriptionId = subscriptionIdOf(invoice)
  if (!customerId) {
    throw new Error('[WEBHOOK] invoice.payment_failed missing customer ID')
  }

  if (subscriptionId) {
    // The invoice may have been paid by the time a late retry arrives
    const subscription = await stripeProxy.subscriptions.retrieve(subscriptionId)
    if (subscription.status === 'active' || subscription.status === 'trialing') return
  }

  // Fail-closed policy: downgrade to START when invoice payment repeatedly fails or subscription turns past_due.
  await subscriptionService.updateSubscription(null, customerId, 'start', subscriptionId ?? undefined)
}
