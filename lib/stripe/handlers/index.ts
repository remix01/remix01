import { stripe } from '@/lib/stripe/client'
import Stripe from 'stripe'
import { handleCheckoutCompleted } from './checkoutCompleted'
import { handlePaymentSucceeded, syncEscrowPayment } from './paymentSucceeded'
import { handlePaymentFailed } from './paymentFailed'
import { handleSubscriptionUpdated } from './subscriptionUpdated'
import { handleConnectAccount } from './connectAccount'
import { handleInvoicePaymentFailed, handleInvoicePaymentSucceeded } from './invoiceEvents'
import { applyStripePaymentEvent } from '@/lib/services/paymentStateService'

export type StripeWebhookHandler = (event: Stripe.Event) => Promise<void>

function isTransientSkip(reason?: string, currentStatus?: string): boolean {
  if (reason === 'missing_local_payment') return true
  if (reason === 'state_guard_skip' && currentStatus === 'pending') return true
  return false
}

async function handleTransferCreated(event: Stripe.Event) {
  const transfer = event.data.object as Stripe.Transfer
  const piId = transfer.metadata?.payment_intent_id
  if (!piId) return

  const { applied, reason, currentStatus } = await applyStripePaymentEvent({
    stripeEvent: event,
    paymentIntentId: piId,
    eventKind: 'transfer_created',
    extraFields: { stripe_transfer_id: transfer.id },
    metadata: { transferId: transfer.id, transferAmount: transfer.amount },
  })

  if (!applied && isTransientSkip(reason, currentStatus)) {
    throw new Error(
      `[WEBHOOK] transfer.created out-of-order for ${piId} (${reason}, status=${currentStatus ?? 'none'}), needs Stripe retry`
    )
  }
}

async function handleChargeRefunded(event: Stripe.Event) {
  const charge = event.data.object as Stripe.Charge
  const piId = typeof charge.payment_intent === 'string'
    ? charge.payment_intent
    : charge.payment_intent?.id

  if (!piId) return
  // Subscription charges have a customer and no escrow
  if (charge.customer) return
  // The event is also sent for partial refunds, which leave the escrow open
  if (charge.refunded === false) {
    console.warn('[WEBHOOK] Partial refund, escrow status unchanged', { paymentIntentId: piId, amountRefunded: charge.amount_refunded })
    return
  }

  let refundId: string | undefined
  const confirmed = new Map<string, Stripe.Refund>()
  if (charge.refunded === true) {
    let page = charge.refunds ?? await stripe.refunds.list({ charge: charge.id, limit: 100 })
    for (let pages = 0; ; pages++) {
      for (const refund of page.data) {
        if (refund.status !== 'succeeded') continue
        const chargeId = typeof refund.charge === 'string' ? refund.charge : refund.charge?.id
        if (!refund.id || chargeId !== charge.id || refund.currency !== charge.currency ||
            !Number.isSafeInteger(refund.amount) || refund.amount <= 0 || confirmed.has(refund.id)) {
          throw new Error('[WEBHOOK] Refund references require reconciliation')
        }
        confirmed.set(refund.id, refund)
      }
      if (!page.has_more) break
      const cursor = page.data.at(-1)?.id
      if (!cursor || pages >= 9) throw new Error('[WEBHOOK] Refund pagination requires reconciliation')
      page = await stripe.refunds.list({ charge: charge.id, limit: 100, starting_after: cursor })
    }
    const total = [...confirmed.values()].reduce((sum, refund) => sum + refund.amount, 0)
    if (!Number.isSafeInteger(total) || total !== charge.amount || charge.amount_refunded !== total) {
      throw new Error('[WEBHOOK] Full refund requires reconciliation')
    }
    refundId = confirmed.keys().next().value
    if (!refundId) throw new Error('[WEBHOOK] Full refund requires reconciliation')
  }

  const { applied, reason, currentStatus } = await applyStripePaymentEvent({
    stripeEvent: event,
    paymentIntentId: piId,
    eventKind: 'charge_refunded',
    extraFields: {
      refunded_at: new Date().toISOString(),
      stripe_charge_id: charge.id,
      ...(refundId ? { stripe_refund_id: refundId } : {}),
    },
    metadata: { refundAmount: charge.amount_refunded, refundIds: [...confirmed.keys()] },
  })

  if (!applied && currentStatus === 'released') {
    console.error('[WEBHOOK] Refund of an escrow that was already paid out, reverse the transfer in Stripe', { paymentIntentId: piId })
  }

  if (!applied && isTransientSkip(reason, currentStatus)) {
    throw new Error(
      `[WEBHOOK] charge.refunded out-of-order for ${piId} (${reason}, status=${currentStatus ?? 'none'}), needs Stripe retry`
    )
  }
}

/** The customer's bank reversed the payment: stop the payout until it is resolved. */
async function handleChargeDisputed(event: Stripe.Event) {
  const dispute = event.data.object as Stripe.Dispute
  const piId = typeof dispute.payment_intent === 'string' ? dispute.payment_intent : dispute.payment_intent?.id
  if (!piId) return

  const { applied, currentStatus } = await applyStripePaymentEvent({
    stripeEvent: event,
    paymentIntentId: piId,
    eventKind: 'dispute_opened',
    extraFields: { stripe_release_status: null },
    metadata: { stripeDisputeId: dispute.id, reason: dispute.reason },
  })
  if (!applied && (currentStatus === 'pending' || currentStatus === 'releasing')) {
    throw new Error('[WEBHOOK] Dispute awaiting escrow state reconciliation')
  }
}

export const stripeWebhookHandlers: Record<string, StripeWebhookHandler> = {
  'checkout.session.completed': handleCheckoutCompleted,
  'payment_intent.succeeded': handlePaymentSucceeded,
  'payment_intent.amount_capturable_updated': syncEscrowPayment,
  'payment_intent.canceled': syncEscrowPayment,
  'charge.dispute.created': handleChargeDisputed,
  'payment_intent.payment_failed': handlePaymentFailed,
  'customer.subscription.updated': handleSubscriptionUpdated,
  'customer.subscription.created': handleSubscriptionUpdated,
  'customer.subscription.deleted': handleSubscriptionUpdated,
  'invoice.payment_succeeded': handleInvoicePaymentSucceeded,
  'invoice.payment_failed': handleInvoicePaymentFailed,
  'transfer.created': handleTransferCreated,
  'charge.refunded': handleChargeRefunded,
  'v2.core.account[requirements].updated': handleConnectAccount,
  'v2.core.account[identity].updated': handleConnectAccount,
  'v2.core.account[configuration.merchant].capability_status_updated': handleConnectAccount,
  'v2.core.account_person.created': handleConnectAccount,
  'v2.core.account_person.updated': handleConnectAccount,
}
