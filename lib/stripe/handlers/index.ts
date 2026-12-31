import Stripe from 'stripe'
import { handleCheckoutCompleted } from './checkoutCompleted'
import { handlePaymentSucceeded, syncEscrowPayment } from './paymentSucceeded'
import { handlePaymentFailed } from './paymentFailed'
import { handleSubscriptionUpdated } from './subscriptionUpdated'
import { handleAccountUpdated, handleConnectAccount } from './connectAccount'
import { handleInvoicePaymentFailed, handleInvoicePaymentSucceeded } from './invoiceEvents'
import { applyStripePaymentEvent } from '@/lib/services/paymentStateService'
import { confirmedRefund, refundFailed, refundRepeated, verifiedTransfer } from '@/lib/services/escrowSettlement'
import { getEscrowByPaymentIntent, getEscrowByTransfer } from '@/lib/escrow'
import { transferReversed } from '@/lib/services/escrowReview'

/** States in which LiftGO still holds the money or is moving it. */
const HOLDING = ['paid', 'disputed', 'releasing', 'resolving']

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

  // The event alone does not prove that the craftsman got the whole amount
  const escrow = await getEscrowByPaymentIntent(piId)
  if (escrow && HOLDING.includes(escrow.status)) {
    const paid = await verifiedTransfer(escrow)
    if (paid?.id !== transfer.id) return
  }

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

/** The craftsman no longer has the money, or not all of it. That is no refund for the customer. */
async function handleTransferReversed(event: Stripe.Event) {
  const transfer = event.data.object as Stripe.Transfer
  const piId = transfer.metadata?.payment_intent_id
  // A transfer made by hand in Stripe has no metadata, only its recorded id
  const escrow = (piId ? await getEscrowByPaymentIntent(piId) : null) ?? await getEscrowByTransfer(transfer.id)
  if (escrow) await transferReversed(escrow, transfer, event.id)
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

  // Also sent while the refund is still pending
  const escrow = await getEscrowByPaymentIntent(piId)
  if (escrow?.status === 'refunded') return refundRepeated(escrow)
  const holding = !!escrow && HOLDING.includes(escrow.status)
  const refund = holding ? await confirmedRefund(escrow) : undefined
  if (holding && !refund) return

  const { applied, reason, currentStatus } = await applyStripePaymentEvent({
    stripeEvent: event,
    paymentIntentId: piId,
    eventKind: 'charge_refunded',
    extraFields: { refunded_at: new Date().toISOString(), ...(refund?.refundId && { stripe_refund_id: refund.refundId }) },
    metadata: { refundAmount: charge.amount_refunded },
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

/** A pending refund was confirmed, or it failed and an admin has to decide again. */
async function handleRefundUpdated(event: Stripe.Event) {
  const object = event.data.object as Stripe.Refund
  const piId = typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent?.id
  if (!piId) return
  const escrow = await getEscrowByPaymentIntent(piId)
  if (!escrow) return
  if (object.status === 'failed' || object.status === 'canceled') return refundFailed(escrow, object)
  // Closed already: finish what an interrupted delivery may have left behind
  if (!HOLDING.includes(escrow.status)) return refundRepeated(escrow)

  const refund = await confirmedRefund(escrow)
  if (!refund) return

  await applyStripePaymentEvent({
    stripeEvent: event,
    paymentIntentId: piId,
    eventKind: 'charge_refunded',
    extraFields: { refunded_at: new Date().toISOString(), ...(refund.refundId && { stripe_refund_id: refund.refundId }) },
  })
}

/** The customer's bank reversed the payment: stop the payout until it is resolved. */
async function handleChargeDisputed(event: Stripe.Event) {
  const dispute = event.data.object as Stripe.Dispute
  const piId = typeof dispute.payment_intent === 'string' ? dispute.payment_intent : dispute.payment_intent?.id
  if (!piId) return

  await applyStripePaymentEvent({
    stripeEvent: event,
    paymentIntentId: piId,
    eventKind: 'dispute_opened',
    metadata: { stripeDisputeId: dispute.id, reason: dispute.reason },
  })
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
  'transfer.reversed': handleTransferReversed,
  'charge.refunded': handleChargeRefunded,
  'charge.refund.updated': handleRefundUpdated,
  // Newer names of the same event; Stripe may send several of them for one refund
  'refund.updated': handleRefundUpdated,
  'refund.failed': handleRefundUpdated,
  'account.updated': handleAccountUpdated,
  'v2.core.account[requirements].updated': handleConnectAccount,
  'v2.core.account[identity].updated': handleConnectAccount,
  'v2.core.account[configuration.merchant].capability_status_updated': handleConnectAccount,
  'v2.core.account_person.created': handleConnectAccount,
  'v2.core.account_person.updated': handleConnectAccount,
}
