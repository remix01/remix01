import { stripeTestMode } from '@/lib/stripe/testMode'
import type Stripe from 'stripe'
import { stripe } from '@/lib/stripe/client'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowByPaymentIntent, getEscrowTransaction, writeAuditLog, type EscrowStatus } from '@/lib/escrow'
import { sendNotification } from '@/lib/notifications'
import { eventBus } from '@/lib/events/eventBus'

/**
 * The only place that moves escrow money. Routes, cron, jobs and agents call it.
 *
 * Rule: a final status is written only after Stripe has confirmed the money.
 *   released = the craftsman's transfer exists (stripe_transfer_id)
 *   refunded = the authorisation is cancelled or the charge is refunded
 *
 * Every step first looks at what Stripe already has, so an interrupted
 * settlement can be run again (resumeSettlement) without paying twice.
 *
 * While a settlement runs, the row is claimed: status 'releasing' (from paid) or
 * 'resolving' (from disputed), and stripe_release_status says which operation.
 */

type Operation = 'release' | 'refund'
type Actor = 'customer' | 'partner' | 'system' | 'admin'

export interface SettlementContext {
  actor: Actor
  actorId?: string
  reason?: string
}

export interface SettlementResult {
  escrowId: string
  status: EscrowStatus
  /** Money is captured, but the craftsman cannot be paid yet (no Stripe account) */
  payoutPending?: boolean
}

export class EscrowError extends Error {
  constructor(message: string, public status: number) {
    super(message)
    this.name = 'EscrowError'
  }
}

const CLAIMED: Record<string, EscrowStatus> = { paid: 'releasing', disputed: 'resolving' }

/** Capture (if needed) and pay the craftsman. */
export function releaseEscrow(escrowId: string, from: 'paid' | 'disputed', ctx: SettlementContext) {
  return settle(escrowId, 'release', from, ctx)
}

/** Return the whole amount to the customer. */
export function refundEscrow(escrowId: string, from: 'paid' | 'disputed', ctx: SettlementContext) {
  return settle(escrowId, 'refund', from, ctx)
}

type EscrowRow = NonNullable<Awaited<ReturnType<typeof getEscrowTransaction>>>

// A cron may resume a decision, never make one. Bind the audit entry to this
// exact claim and its financial terms, including on each recovery.
async function releaseDecision(row: EscrowRow, ctx: SettlementContext): Promise<SettlementContext> {
  if (!stripeTestMode()) throw new EscrowError('Izplačila niso omogočena.', 403)
  if (ctx.actor === 'system') {
    if (row.stripe_release_status !== 'release') throw new EscrowError('Manjka odločitev.', 409)
    const { data, error } = await supabaseAdmin.from('escrow_audit_log')
      .select('new_state').eq('transaction_id', row.id).eq('action', 'release_approved')
    if (error) throw new EscrowError('Preverjanje odločitve ni uspelo.', 503)
    const decision = data?.map(r => r.new_state as Record<string, unknown> | null).find(d =>
      d && d.version === row.lock_version && d.partner === row.partner_id &&
      d.intent === row.stripe_payment_intent_id && d.amount === row.amount_total_cents && d.net === row.payout_cents &&
      typeof d.actor_id === 'string' && d.actor_id !== row.partner_id &&
      (d.actor === 'admin' || (d.actor === 'customer' && d.actor_id === row.user_id &&
        row.status !== 'disputed' && row.status !== 'resolving')))
    if (!decision || typeof decision.actor_id !== 'string' ||
        (decision.actor !== 'admin' && decision.actor !== 'customer')) throw new EscrowError('Manjka potrditev izplačila.', 409)
    ctx = { actor: decision.actor, actorId: decision.actor_id, reason: 'approved_retry' }
  }
  if (!ctx.actorId || ctx.actorId === row.partner_id ||
      (ctx.actor !== 'admin' && !(ctx.actor === 'customer' && ctx.actorId === row.user_id && row.status !== 'disputed' && row.status !== 'resolving'))) {
    throw new EscrowError('Izplačilo ni dovoljeno.', 403)
  }
  return ctx
}

async function recordDecision(row: EscrowRow, ctx: SettlementContext) {
  const { error } = await supabaseAdmin.from('escrow_audit_log').insert({
    transaction_id: row.id, action: 'release_approved', performed_by: ctx.actorId,
    new_state: {
      actor: ctx.actor, actor_id: ctx.actorId, reason: ctx.reason, version: row.lock_version,
      partner: row.partner_id, intent: row.stripe_payment_intent_id, amount: row.amount_total_cents, net: row.payout_cents,
    },
  })
  if (error) {
    console.error('[ESCROW] Approval not recorded', error.code)
    throw new EscrowError('Odločitve ni bilo mogoče evidentirati.', 503)
  }
}

async function settle(escrowId: string, op: Operation, from: 'paid' | 'disputed', ctx: SettlementContext) {
  const escrow = await getEscrowTransaction(escrowId)
  if (!escrow) throw new EscrowError('Transakcija ne obstaja.', 404)
  if (escrow.status !== from) throw new EscrowError('Stanje plačila se je spremenilo.', 409)
  if (!escrow.stripe_payment_intent_id) throw new EscrowError('Transakcija nima Stripe plačila.', 409)

  if (op === 'release') {
    ctx = await releaseDecision(escrow, ctx)
    // Persist authorization for the target version before the CAS can commit.
    // A lost claim response must never strand a version without its decision.
    await recordDecision({ ...escrow, lock_version: (escrow.lock_version ?? 0) + 1 }, ctx)
  }
  const { data: claimed, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({
      status: CLAIMED[from],
      stripe_release_status: op,
      lock_version: (escrow.lock_version ?? 0) + 1,
    })
    .eq('id', escrowId)
    .eq('status', from)
    .eq('lock_version', escrow.lock_version ?? 0)
    .select('*')
    .maybeSingle()

  if (error) throw new Error(`[ESCROW] claim: ${error.message}`)
  if (!claimed) {
    const current = (await getEscrowTransaction(escrowId))?.status
    throw new EscrowError(`Transakcija je v stanju '${current}', zato operacija ni mogoča.`, 409)
  }
  return run(claimed, op, from, ctx)
}

/** Finishes a settlement whose process died or whose Stripe outcome was unknown. */
export async function resumeSettlement(escrowId: string): Promise<SettlementResult> {
  const escrow = await getEscrowTransaction(escrowId)
  const from = escrow?.status === 'releasing' ? 'paid' : escrow?.status === 'resolving' ? 'disputed' : null
  const op = escrow?.stripe_release_status
  if (!escrow || !from || (op !== 'release' && op !== 'refund')) {
    throw new EscrowError('Transakcija ni v prekinjeni obdelavi.', 409)
  }

  const recovery: SettlementContext = { actor: 'system', actorId: 'recovery', reason: 'resumed_after_interruption' }
  const decision = op === 'release' ? await releaseDecision(escrow, recovery) : recovery
  if (op === 'release') await recordDecision({ ...escrow, lock_version: escrow.lock_version + 1 }, decision)
  // A new version, so that two recoveries cannot both continue
  const { data: claimed, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({ lock_version: escrow.lock_version + 1 })
    .eq('id', escrowId)
    .eq('status', escrow.status)
    .eq('lock_version', escrow.lock_version)
    .select('*')
    .maybeSingle()
  if (error) throw new Error(`[ESCROW] resume: ${error.message}`)
  if (!claimed) throw new EscrowError('Transakcijo že obdeluje drug proces.', 409)

  return run(claimed, op, from, decision)
}

async function run(escrow: any, op: Operation, from: 'paid' | 'disputed', ctx: SettlementContext): Promise<SettlementResult> {
  try {
    if (op === 'refund') {
      const refundId = await returnMoney(escrow)
      await finalize(escrow, 'refunded', from, ctx, {
        refunded_at: new Date().toISOString(),
        ...(refundId ? { stripe_refund_id: refundId } : {}),
      })
      return { escrowId: escrow.id, status: 'refunded' }
    }

    // Revalidate the claimed terms against the durable, version-bound approval.
    await releaseDecision(escrow, { actor: 'system' })
    const chargeId = await captureFunds(escrow)
    const destination = await payoutAccount(escrow.partner_id)
    if (!destination) {
      // The customer's money is safe with us, but nobody has been paid: not 'released'
      // but back to 'paid', also after a dispute: the decision has been made and
      // the hourly payout cron repeats it.
      await unclaim(escrow, from, WAITING_FOR_CONNECT, 'paid', true)
      return { escrowId: escrow.id, status: 'paid', payoutPending: true }
    }

    const charge = await stripe.charges.retrieve(chargeId)
    if (charge.disputed || charge.refunded || charge.amount_refunded !== 0 || !charge.captured ||
        charge.currency !== 'eur' || charge.amount_captured !== escrow.amount_total_cents ||
        charge.payment_intent !== escrow.stripe_payment_intent_id || charge.livemode !== false) {
      throw new EscrowError('Bremenitev je sporna, vrnjena ali nepotrjena.', 409)
    }
    const transferId = await payCraftsman(escrow, chargeId, destination)
    await finalize(escrow, 'released', from, ctx, {
      stripe_transfer_id: transferId,
      stripe_release_completed_at: new Date().toISOString(),
      released_at: new Date().toISOString(),
    })
    await recordCommission(escrow, transferId, destination)
    announceRelease(escrow, transferId)
    return { escrowId: escrow.id, status: 'released' }
  } catch (err) {
    if (isDefinitive(err)) {
      await unclaim(escrow, from, message(err))
    } else {
      // Stripe may have done it (time-out, lost connection), or we could not save
      // the result. Stay claimed: the cron checks Stripe and finishes the job.
      console.error(`[ESCROW] ${op} of ${escrow.id} interrupted, left for recovery:`, message(err))
    }
    throw err
  }
}

/** Collects the authorised amount. Returns the charge that funds the transfer. */
async function captureFunds(escrow: any): Promise<string> {
  let pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  if (pi.livemode !== false || pi.amount !== escrow.amount_total_cents || pi.currency !== 'eur') {
    throw new EscrowError('Znesek ali način plačila se ne ujema.', 409)
  }
  if (pi.status === 'requires_capture') {
    if (pi.amount_capturable !== escrow.amount_total_cents) throw new EscrowError('Avtorizacija ne pokriva celotne ponudbe.', 409)
    pi = await stripe.paymentIntents.capture(escrow.stripe_payment_intent_id, {}, { idempotencyKey: `escrow-capture:${escrow.id}` })
  }
  if (pi.status !== 'succeeded' || pi.amount_received !== escrow.amount_total_cents) {
    throw new EscrowError(`Plačila ni mogoče prevzeti (Stripe: ${pi.status}).`, 409)
  }
  const chargeId = typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id
  if (!chargeId) throw new EscrowError('Stripe plačilo nima bremenitve.', 409)

  if (escrow.stripe_capture_status !== 'captured' || escrow.stripe_charge_id !== chargeId) {
    const { error } = await supabaseAdmin
      .from('escrow_transactions')
      .update({
        stripe_capture_status: 'captured',
        stripe_capture_completed_at: new Date().toISOString(),
        stripe_charge_id: chargeId,
      })
      .eq('id', escrow.id)
    if (error) throw new Error('[ESCROW] Failed to record capture')
  }
  return chargeId
}

/**
 * A card authorisation expires after about 7 days. Collect the money before that
 * and hold it on the platform account; the escrow status does not change.
 */
export async function secureFunds(escrowId: string): Promise<void> {
  const escrow = await getEscrowTransaction(escrowId)
  if (!escrow?.stripe_payment_intent_id || !['paid', 'disputed'].includes(escrow.status)) return
  await captureFunds(escrow)
}

async function payoutAccount(partnerId: string | null): Promise<string | null> {
  if (!partnerId) return null
  const { data, error } = await supabaseAdmin
    .from('obrtnik_profiles')
    .select('stripe_account_id')
    .eq('id', partnerId)
    .maybeSingle()
  if (error) throw new Error(`[ESCROW] payout account: ${error.message}`)
  if (!data?.stripe_account_id) return null

  const account = await stripe.accounts.retrieve(data.stripe_account_id)
  return account.id === data.stripe_account_id && account.payouts_enabled && account.details_submitted &&
    account.capabilities?.transfers === 'active' && (!account.metadata?.userId || account.metadata.userId === partnerId) ? account.id : null
}

async function findTransfer(escrowId: string): Promise<Stripe.Transfer | undefined> {
  const { data, has_more } = await stripe.transfers.list({ transfer_group: escrowId, limit: 2 })
  if (has_more || data.length > 1 || data[0]?.reversed) {
    throw new EscrowError('Potreben je ročni pregled prenosov.', 409)
  }
  return data[0]
}

async function payCraftsman(escrow: any, chargeId: string, destination: string): Promise<string> {
  const existing = await findTransfer(escrow.id)
  if (existing) {
    if (existing.destination !== destination || existing.source_transaction !== chargeId ||
        existing.amount !== escrow.payout_cents || existing.currency !== 'eur' || existing.amount_reversed !== 0) {
      throw new EscrowError('Obstoječi prenos se ne ujema.', 409)
    }
    return existing.id
  }

  const transfer = await stripe.transfers.create({
    amount: escrow.payout_cents,
    currency: 'eur',
    destination,
    source_transaction: chargeId,
    transfer_group: escrow.id,
    metadata: { escrow_id: escrow.id, payment_intent_id: escrow.stripe_payment_intent_id },
    description: `LiftGO izplačilo ${escrow.id}`,
  }, { idempotencyKey: `escrow-transfer:${escrow.id}` })
  return transfer.id
}

/** Cancels the authorisation, or refunds the charge if it was already captured. */
async function returnMoney(escrow: any): Promise<string | null> {
  if (await findTransfer(escrow.id)) {
    throw new EscrowError('Izvajalec je že izplačan. Najprej je treba v Stripu razveljaviti izplačilo.', 409)
  }

  const pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  if (pi.status === 'canceled') return null
  if (pi.status !== 'succeeded') {
    await stripe.paymentIntents.cancel(pi.id, { cancellation_reason: 'requested_by_customer' })
    return null
  }

  try {
    const refund = await stripe.refunds.create(
      { payment_intent: pi.id, reason: 'requested_by_customer' },
      { idempotencyKey: `escrow-refund:${escrow.id}` },
    )
    if (refund.status === 'failed' || refund.status === 'canceled') {
      throw new EscrowError(`Vračilo ni uspelo (Stripe: ${refund.failure_reason ?? refund.status}).`, 402)
    }
    if (refund.status !== 'succeeded') {
      const current = await stripe.refunds.retrieve(refund.id)
      if (current.status !== 'succeeded') throw new Error('Stripe vračilo še ni potrjeno.')
    }
    return refund.id
  } catch (err: any) {
    if (err?.code === 'charge_already_refunded') {
      const prior = await stripe.refunds.list({ payment_intent: pi.id, limit: 2 })
      const confirmed = prior.data.find(r => r.status === 'succeeded' && r.amount === escrow.amount_total_cents && r.currency === 'eur')
      if (confirmed) return confirmed.id
      throw new Error('Stripe vračilo zahteva uskladitev.')
    }
    throw err
  }
}

async function finalize(escrow: any, status: 'released' | 'refunded', from: EscrowStatus, ctx: SettlementContext, fields: Record<string, unknown>) {
  const { data, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({ ...fields, status, notes: null })
    .eq('id', escrow.id)
    .eq('status', CLAIMED[from])
    .eq('lock_version', escrow.lock_version)
    .select('id')
  if (error) throw new Error(`[ESCROW] finalize: ${error.message}`)

  if (!data?.length) {
    // Stripe's webhook for the same money can be faster than this response
    const current = (await getEscrowTransaction(escrow.id))?.status
    if (current !== status) throw new Error(`[ESCROW] finalize: ${escrow.id} is '${current}', expected '${status}'`)
  }

  await writeAuditLog({
    transactionId: escrow.id,
    eventType: status,
    actor: ctx.actor,
    actorId: ctx.actorId,
    statusBefore: from,
    statusAfter: status,
    amountCents: escrow.amount_total_cents,
    metadata: { reason: ctx.reason, ...fields },
  })
}

const WAITING_FOR_CONNECT = 'Izplačilo čaka: izvajalec nima aktivnega Stripe računa.'

async function unclaim(escrow: any, from: EscrowStatus, note: string, to: EscrowStatus = from, retry = false) {
  const { error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({
      status: to, notes: note.slice(0, 500),
      // Only a confirmed release waiting for Connect may enter the retry queue.
      stripe_release_status: retry ? 'release' : null,
    })
    .eq('id', escrow.id)
    .eq('status', CLAIMED[from])
    .eq('lock_version', escrow.lock_version)
  if (error) throw new Error('[ESCROW] Failed to restore settlement state')
}

async function recordCommission(escrow: any, transferId: string, accountId: string | null) {
  const now = new Date().toISOString()
  const { error } = await supabaseAdmin.from('commission_logs').insert({
    escrow_id: escrow.id,
    partner_id: escrow.partner_id,
    inquiry_id: escrow.inquiry_id,
    gross_amount_cents: escrow.amount_total_cents,
    commission_rate: escrow.commission_rate,
    commission_cents: escrow.commission_cents,
    partner_payout_cents: escrow.payout_cents,
    stripe_account_id: accountId,
    stripe_transfer_id: transferId,
    status: 'transferred',
    captured_at: now,
    transferred_at: now,
  })
  // The money has moved and the escrow says so; a missing report row must not
  // turn that into a failure. backfillCommissions() adds it later.
  if (error && error.code !== '23505') {
    console.error(`[ESCROW] commission of ${escrow.id} not recorded:`, error.message)
  }
}

/** Adds the commission rows that could not be written at release time. */
export async function backfillCommissions(limit = 50): Promise<number> {
  const { data: released, error } = await supabaseAdmin
    .from('escrow_transactions')
    .select('*')
    .eq('status', 'released')
    .order('released_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`[ESCROW] backfill: ${error.message}`)
  if (!released?.length) return 0

  const { data: logs, error: logsError } = await supabaseAdmin
    .from('commission_logs')
    .select('escrow_id')
    .in('escrow_id', released.map((e: any) => e.id))
  if (logsError) throw new Error(`[ESCROW] backfill: ${logsError.message}`)

  const known = new Set((logs ?? []).map((l: any) => l.escrow_id))
  const missing = released.filter((e: any) => !known.has(e.id) && e.stripe_transfer_id && e.partner_id)
  for (const escrow of missing) {
    await recordCommission(escrow, escrow.stripe_transfer_id!, null)
  }
  return missing.length
}

function announceRelease(escrow: any, transferId: string) {
  // Analytics and the business channel; delivered through the outbox
  eventBus.emit('payment.released', {
    taskId: escrow.inquiry_id ?? escrow.id,
    partnerId: escrow.partner_id ?? '',
    amount: escrow.amount_total_cents / 100,
    commission: escrow.commission_cents / 100,
    netAmount: escrow.payout_cents / 100,
    releasedAt: new Date().toISOString(),
    stripeTransferId: transferId,
  })
  if (!escrow.partner_id) return
  sendNotification({
    userId: escrow.partner_id,
    type: 'placilo_prejeto',
    title: 'Plačilo prejeto! 💶',
    message: `Izplačilo €${(escrow.payout_cents / 100).toFixed(2)} bo obdelano v 2–5 delovnih dneh.`,
    link: '/obrtnik/ponudbe',
    metadata: { escrowId: escrow.id, payoutCents: escrow.payout_cents },
  }).catch((err: unknown) => console.error('[ESCROW] placilo_prejeto notification failed:', err))
}

/**
 * Brings the escrow in line with its PaymentIntent. Used by the webhooks and by
 * the reconciliation cron, for a payment that Supabase has not heard about.
 */
export async function syncEscrowWithPaymentIntent(
  pi: Pick<Stripe.PaymentIntent, 'id' | 'status'> & Partial<Stripe.PaymentIntent>,
  source: string,
): Promise<{ applied: boolean; reason?: 'missing_local_payment' | 'nothing_to_do' }> {
  const escrow = await getEscrowByPaymentIntent(pi.id)
  if (!escrow) return { applied: false, reason: 'missing_local_payment' }

  let next: { status: EscrowStatus; from: EscrowStatus[]; fields: Record<string, unknown> } | null = null
  if (pi.status === 'succeeded' && ['pending', 'paid', 'disputed'].includes(escrow.status)) {
    const charge = typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id
    if (!charge || pi.amount_received !== escrow.amount_total_cents || pi.currency !== 'eur') {
      throw new Error('Stripe capture does not match escrow')
    }
    if (escrow.stripe_capture_status === 'captured' && escrow.stripe_charge_id === charge && escrow.status !== 'pending') {
      return { applied: false, reason: 'nothing_to_do' }
    }
    const time = new Date().toISOString()
    next = { status: escrow.status === 'disputed' ? 'disputed' : 'paid', from: ['pending', 'paid', 'disputed'],
      fields: { paid_at: escrow.paid_at ?? time, stripe_capture_status: 'captured', stripe_charge_id: charge, stripe_capture_completed_at: time } }
  } else if (pi.status === 'requires_capture') {
    if (pi.currency !== 'eur' || pi.amount !== escrow.amount_total_cents || pi.amount_capturable !== escrow.amount_total_cents) {
      throw new Error('Stripe authorization does not match escrow')
    }
    next = { status: 'paid', from: ['pending'], fields: { paid_at: new Date().toISOString() } }
  } else if (pi.status === 'canceled') {
    // Abandoned or expired authorisation: there is no money to hold any more
    next = { status: 'cancelled', from: ['pending', 'paid', 'disputed'], fields: { notes: 'Stripe avtorizacija je preklicana ali potekla.' } }
  }
  if (!next || !next.from.includes(escrow.status as EscrowStatus)) return { applied: false, reason: 'nothing_to_do' }

  const { data, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({ ...next.fields, status: next.status })
    .eq('id', escrow.id)
    .eq('status', escrow.status)
    .select('id')
  if (error) throw new Error(`[ESCROW] sync: ${error.message}`)
  if (!data?.length) return { applied: false, reason: 'nothing_to_do' }

  await writeAuditLog({
    transactionId: escrow.id,
    eventType: pi.status === 'succeeded' ? 'captured' : next.status as 'paid' | 'cancelled',
    actor: 'system',
    statusBefore: escrow.status as EscrowStatus,
    statusAfter: next.status,
    amountCents: escrow.amount_total_cents,
    metadata: { source, stripeStatus: pi.status },
  })
  return { applied: true }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** True when it is certain that Stripe did not carry the operation out. */
function isDefinitive(err: unknown): boolean {
  if (err instanceof EscrowError) return true
  const type = (err as { type?: string } | null)?.type
  return !!type?.startsWith('Stripe') && type !== 'StripeConnectionError' && type !== 'StripeAPIError'
}
