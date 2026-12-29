import type Stripe from 'stripe'
import { stripe } from '@/lib/stripe/client'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowByPaymentIntent, getEscrowTransaction, writeAuditLog, type EscrowStatus } from '@/lib/escrow'
import { syncDispute, type DisputeDecision } from '@/lib/services/escrowDispute'
import { REFUND_FAILED } from '@/lib/payments/stage'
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
  /** Saved on the dispute record */
  adminNotes?: string
}

export interface SettlementResult {
  escrowId: string
  status: EscrowStatus
  /** Money is captured, but the craftsman cannot be paid yet (no Stripe account) */
  payoutPending?: boolean
  /** Stripe accepted the refund but has not confirmed it; the escrow stays claimed until it does */
  refundPending?: boolean
}

export class EscrowError extends Error {
  constructor(message: string, public status: number) {
    super(message)
    this.name = 'EscrowError'
  }
}

/** Stripe and the database disagree about the money: automation stops until an admin decides. */
export class ReviewRequiredError extends EscrowError {
  constructor(reason: string) {
    super(`Transakcija zahteva ročni pregled: ${reason}`, 409)
    this.name = 'ReviewRequiredError'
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

async function settle(escrowId: string, op: Operation, from: 'paid' | 'disputed', ctx: SettlementContext) {
  const escrow = await getEscrowTransaction(escrowId)
  if (!escrow) throw new EscrowError('Transakcija ne obstaja.', 404)
  if (!escrow.stripe_payment_intent_id) throw new EscrowError('Transakcija nima Stripe plačila.', 409)
  // An admin may try again; the same checks run again
  if (escrow.stripe_release_status === 'review' && ctx.actor !== 'admin') {
    throw new ReviewRequiredError(escrow.notes ?? 'stanje v Stripu ni jasno.')
  }

  const decision: DisputeDecision = {
    resolution: op === 'refund' ? 'full_refund' : 'release_to_obrtnik',
    by: ctx.actorId ?? null,
    notes: ctx.adminNotes || null,
  }
  const { data: claimed, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({
      status: CLAIMED[from],
      stripe_release_status: op,
      lock_version: (escrow.lock_version ?? 0) + 1,
      // In the same write, so that an interruption cannot lose who decided and why
      ...(ctx.actor === 'admin' && {
        metadata: { ...(escrow.metadata as object | null), dispute_decision: decision },
      }),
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
  // The dispute, if there is one, shows the decision while Stripe works on it
  if (ctx.actor === 'admin') await followDispute(escrowId)
  return run(claimed, op, from, ctx)
}

/** The record must not stop or fail a settlement; the cron repeats what could not be saved. */
async function followDispute(escrowId: string) {
  await syncDispute(escrowId).catch((err: unknown) =>
    console.error(`[ESCROW] dispute of ${escrowId} not updated:`, message(err)))
}

/** Finishes a settlement whose process died or whose Stripe outcome was unknown. */
export async function resumeSettlement(escrowId: string): Promise<SettlementResult> {
  const escrow = await getEscrowTransaction(escrowId)
  const from = escrow?.status === 'releasing' ? 'paid' : escrow?.status === 'resolving' ? 'disputed' : null
  const op = escrow?.stripe_release_status
  if (!escrow || !from || (op !== 'release' && op !== 'refund')) {
    throw new EscrowError('Transakcija ni v prekinjeni obdelavi.', 409)
  }

  // updated_at lets only one of two recoveries continue. lock_version stays: it is part
  // of the idempotency key, and Stripe must see the repeat of an unanswered request as the same one.
  const { data: claimed, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', escrowId)
    .eq('status', escrow.status)
    .eq('lock_version', escrow.lock_version)
    .eq('updated_at', escrow.updated_at)
    .select('*')
    .maybeSingle()
  if (error) throw new Error(`[ESCROW] resume: ${error.message}`)
  if (!claimed) throw new EscrowError('Transakcijo že obdeluje drug proces.', 409)

  return run(claimed, op, from, { actor: 'system', actorId: 'recovery', reason: 'resumed_after_interruption' })
}

async function run(escrow: any, op: Operation, from: 'paid' | 'disputed', ctx: SettlementContext): Promise<SettlementResult> {
  try {
    if (op === 'refund') {
      const { refundId, confirmed } = await returnMoney(escrow)
      if (!confirmed) {
        // The claim stays: nobody can release or refund meanwhile. The refund webhook
        // or the cron finishes it.
        const { error } = await supabaseAdmin
          .from('escrow_transactions')
          .update({ notes: 'Vračilo čaka na potrditev Stripa.', ...(refundId && { stripe_refund_id: refundId }) })
          .eq('id', escrow.id)
          .eq('status', CLAIMED[from])
        // Only information: the next step asks Stripe again
        if (error) console.error(`[ESCROW] pending refund of ${escrow.id} not recorded:`, error.message)
        return { escrowId: escrow.id, status: CLAIMED[from], refundPending: true }
      }
      await finalize(escrow, 'refunded', from, ctx, {
        refunded_at: new Date().toISOString(),
        ...(refundId ? { stripe_refund_id: refundId } : {}),
      })
      return { escrowId: escrow.id, status: 'refunded' }
    }

    const { pi, chargeId } = await captureFunds(escrow)
    const { live } = await refundsOf(pi)
    if (live.length) throw new ReviewRequiredError(`za plačilo že obstaja vračilo ${live[0].id}.`)
    const account = await payoutAccount(escrow.partner_id)
    // Before asking whether the account can be paid: it may have been paid already
    const existing = await findTransfer(escrow, pi, account, ctx.actor === 'admin')
    if (!existing && !(account && (await stripe.accounts.retrieve(account)).payouts_enabled)) {
      // The customer's money is safe with us, but nobody has been paid: not 'released'
      // but back to 'paid', also after a dispute: the decision has been made and
      // the hourly payout cron repeats it.
      await unclaim(escrow, from, 'Izplačilo čaka: izvajalec nima aktivnega Stripe računa.', 'paid')
      return { escrowId: escrow.id, status: 'paid', payoutPending: true }
    }

    const transferId = existing?.id ?? await payCraftsman(escrow, chargeId, account!)
    await finalize(escrow, 'released', from, ctx, {
      stripe_transfer_id: transferId,
      stripe_release_completed_at: new Date().toISOString(),
      released_at: new Date().toISOString(),
    })
    await recordCommission(escrow, transferId, account)
    announceRelease(escrow, transferId)
    return { escrowId: escrow.id, status: 'released' }
  } catch (err) {
    if (err instanceof ReviewRequiredError || isKeyReusedDifferently(err)) {
      console.error(`[ESCROW] ${op} of ${escrow.id} stopped for review:`, message(err))
      await unclaim(escrow, from, message(err), from, 'review')
    } else if (isDefinitive(err)) {
      await unclaim(escrow, from, message(err))
    } else {
      // Stripe may have done it (time-out, lost connection), or we could not save
      // the result. Stay claimed: the cron checks Stripe and finishes the job.
      console.error(`[ESCROW] ${op} of ${escrow.id} interrupted, left for recovery:`, message(err))
    }
    throw err
  } finally {
    await followDispute(escrow.id)
  }
}

/** Collects the authorised amount. Returns the charge that funds the transfer. */
async function captureFunds(escrow: any): Promise<{ pi: Stripe.PaymentIntent; chargeId: string }> {
  let pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  if (pi.status === 'requires_capture') {
    pi = await stripe.paymentIntents.capture(escrow.stripe_payment_intent_id)
  }
  if (pi.status !== 'succeeded') {
    throw new EscrowError(`Plačila ni mogoče prevzeti (Stripe: ${pi.status}).`, 409)
  }
  const chargeId = idOf(pi.latest_charge)
  if (!chargeId) throw new EscrowError('Stripe plačilo nima bremenitve.', 409)

  if (escrow.stripe_capture_status !== 'captured') {
    const { error } = await supabaseAdmin
      .from('escrow_transactions')
      .update({
        stripe_capture_status: 'captured',
        stripe_capture_completed_at: new Date().toISOString(),
        stripe_charge_id: chargeId,
      })
      .eq('id', escrow.id)
    // Only information: the next step asks Stripe again
    if (error) console.error(`[ESCROW] capture of ${escrow.id} not recorded:`, error.message)
  }
  return { pi, chargeId }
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
  return data?.stripe_account_id ?? null
}

/**
 * The transfer that already paid this escrow, or undefined when nothing was paid.
 * Stripe gives a transfer the group of the payment that funds it, which is the offer.
 * An offer can have an earlier, refunded payment, so the group alone does not say
 * which escrow was paid.
 *
 * Only one complete transfer to the right account counts. Anything else needs a
 * person: neither paying again nor calling it paid would be safe.
 */
async function findTransfer(
  escrow: any, pi: Stripe.PaymentIntent, account: string | null, allowReversed: boolean,
): Promise<Stripe.Transfer | undefined> {
  const chargeId = idOf(pi.latest_charge)
  const group = pi.transfer_group ?? (chargeId ? (await stripe.charges.retrieve(chargeId)).transfer_group : null)

  const all: Stripe.Transfer[] = []
  let after: string | undefined
  // Without a group nothing was paid from this charge: Stripe sets it with the first transfer
  for (let more = !!group; more;) {
    const page = await stripe.transfers.list({ transfer_group: group!, limit: 100, ...(after && { starting_after: after }) })
    all.push(...page.data)
    after = page.data.at(-1)?.id
    more = page.has_more && !!after
  }
  // The one we recorded counts wherever it is
  if (escrow.stripe_transfer_id && !all.some((t) => t.id === escrow.stripe_transfer_id)) {
    all.push(await stripe.transfers.retrieve(escrow.stripe_transfer_id))
  }

  // One without a charge and without our metadata was made by hand and may be for this escrow
  const related = all.filter((t) =>
    t.id === escrow.stripe_transfer_id ||
    t.metadata?.escrow_id === escrow.id ||
    (!!chargeId && idOf(t.source_transaction) === chargeId) ||
    (!t.source_transaction && !t.metadata?.escrow_id))
  const kept = related.filter((t) => t.amount > (t.amount_reversed ?? 0))

  if (!kept.length) {
    if (related.length && !allowReversed) {
      throw new ReviewRequiredError(`nakazilo ${related[0].id} je bilo v celoti razveljavljeno.`)
    }
    return undefined
  }
  if (kept.length > 1) throw new ReviewRequiredError(`več nakazil: ${kept.map((t) => t.id).join(', ')}.`)

  const [t] = kept
  const wrong = [
    t.amount_reversed > 0 && `delno razveljavljeno (${t.amount_reversed} centov)`,
    t.amount !== escrow.payout_cents && `znesek ${t.amount} namesto ${escrow.payout_cents} centov`,
    t.currency !== 'eur' && `valuta ${t.currency}`,
    (!account || idOf(t.destination) !== account) && 'drug Stripe račun',
    (!chargeId || idOf(t.source_transaction) !== chargeId) && 'druga bremenitev',
    t.metadata?.escrow_id && t.metadata.escrow_id !== escrow.id && 'druga escrow transakcija',
  ].filter(Boolean)
  if (wrong.length) throw new ReviewRequiredError(`nakazilo ${t.id}: ${wrong.join(', ')}.`)
  return t
}

/**
 * For the transfer webhook: the transfer that pays this escrow in full. A wrong one
 * stops automation instead of closing the escrow.
 */
export async function verifiedTransfer(escrow: any): Promise<Stripe.Transfer | undefined> {
  try {
    const pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
    return await findTransfer(escrow, pi, await payoutAccount(escrow.partner_id), true)
  } catch (err) {
    if (!(err instanceof ReviewRequiredError)) throw err
    console.error(`[ESCROW] transfer of ${escrow.id} needs review:`, err.message)
    // A running settlement ('releasing', 'resolving') makes the same check itself
    const { error } = await supabaseAdmin
      .from('escrow_transactions')
      .update({ stripe_release_status: 'review', notes: err.message.slice(0, 500) })
      .eq('id', escrow.id)
      .in('status', ['paid', 'disputed'])
    if (error) throw new Error(`[ESCROW] review: ${error.message}`)
    return undefined
  }
}

const idOf = (ref: string | { id: string } | null | undefined) => (typeof ref === 'string' ? ref : ref?.id)

async function payCraftsman(escrow: any, chargeId: string, destination: string): Promise<string> {
  const transfer = await stripe.transfers.create({
    amount: escrow.payout_cents,
    currency: 'eur',
    destination,
    // No transfer_group: Stripe takes it from the charge and refuses another one
    source_transaction: chargeId,
    metadata: { escrow_id: escrow.id, payment_intent_id: escrow.stripe_payment_intent_id },
    description: `LiftGO izplačilo ${escrow.id}`,
    // Per claim: Stripe replays a stored failure when a key is reused. A recovery keeps
    // the key, so a request whose answer was lost cannot pay a second time.
  }, { idempotencyKey: `escrow-transfer:${escrow.id}:${escrow.lock_version}` })
  return transfer.id
}

/** Refunds that returned money or still may, and whether Stripe confirmed the whole amount. */
async function refundsOf(pi: Stripe.PaymentIntent) {
  const all: Stripe.Refund[] = []
  let after: string | undefined
  for (let more = pi.status === 'succeeded'; more;) {
    const page = await stripe.refunds.list({ payment_intent: pi.id, limit: 100, ...(after && { starting_after: after }) })
    all.push(...page.data)
    after = page.data.at(-1)?.id
    more = page.has_more && !!after
  }
  const live = all.filter((r) => r.status !== 'failed' && r.status !== 'canceled')
  const total = (refunds: Stripe.Refund[]) => refunds.reduce((sum, r) => sum + r.amount, 0)
  return {
    all,
    live,
    requested: live.length > 0 && total(live) >= pi.amount_received,
    confirmed: live.length > 0 && total(live.filter((r) => r.status === 'succeeded')) >= pi.amount_received,
  }
}

/**
 * For the refund webhooks: whether the customer has the whole amount back. The event alone
 * does not say so, a refund can be pending. A refund that is under way outside our own
 * settlement stops automation, so that the money is not paid out as well.
 */
export async function confirmedRefund(escrow: any): Promise<{ refundId: string | null } | undefined> {
  const pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  if (pi.status === 'canceled') return { refundId: null }
  const { live, confirmed } = await refundsOf(pi)
  if (confirmed) return { refundId: live[0].id }
  if (live.length) {
    const { error } = await supabaseAdmin
      .from('escrow_transactions')
      .update({ stripe_release_status: 'review', notes: `Vračilo ${live[0].id} v Stripu še ni potrjeno ali ni celotno.` })
      .eq('id', escrow.id)
      .in('status', ['paid', 'disputed'])
    if (error) throw new Error(`[ESCROW] review: ${error.message}`)
  }
  return undefined
}

/**
 * A refund that failed. While its settlement is waiting, that settlement ends and an admin
 * decides again. Banks can also reject a refund days after Stripe called it succeeded; then
 * the closed escrow is opened again. No money moves here.
 */
export async function refundFailed(escrow: any, refund: Pick<Stripe.Refund, 'id' | 'metadata'>): Promise<void> {
  if (['releasing', 'resolving'].includes(escrow.status)) {
    // Another refund says nothing about the settlement that is waiting now
    if (escrow.stripe_release_status !== 'refund' || refund.metadata?.escrow_id !== escrow.id ||
      refund.metadata?.lock_version !== String(escrow.lock_version)) return
    try {
      await resumeSettlement(escrow.id)
    } catch (err) {
      const now = await getEscrowTransaction(escrow.id)
      // Expected: the claim was given back. If not, Stripe has to send the event again.
      if (now?.status === escrow.status && now?.lock_version === escrow.lock_version) throw err
    }
    return
  }

  const interrupted = ['paid', 'disputed'].includes(escrow.status) && escrow.stripe_release_status === 'review'
  if (escrow.status !== 'refunded' && !interrupted) return
  const pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  if (pi.status !== 'succeeded' || (await refundsOf(pi)).confirmed) return

  if (escrow.status === 'refunded') {
    const { data: disputes, error: disputeError } = await supabaseAdmin
      .from('escrow_disputes').select('id').eq('escrow_id', escrow.id).limit(1)
    if (disputeError) throw new Error(`[ESCROW] failed refund: ${disputeError.message}`)
    let status: EscrowStatus = disputes?.length ? 'disputed' : 'paid'
    const notes = `Vračilo ${refund.id} pri banki ni uspelo. Stranka denarja ni prejela.`
    // Not an allowed transition, so that nothing else can open a closed escrow
    const save = (fields: { status?: EscrowStatus; stripe_release_status: string; refunded_at?: null; notes: string }) =>
      supabaseAdmin
        .from('escrow_transactions')
        .update(fields)
        .eq('id', escrow.id)
        .eq('status', 'refunded')
        .eq('lock_version', escrow.lock_version)
        .select('id')
    let { data, error } = await save({ status, stripe_release_status: 'review', refunded_at: null, notes })
    if (error?.code === '23505') {
      // The customer has paid the offer again meanwhile, and only one payment of an offer can be open
      if (escrow.stripe_release_status === REFUND_FAILED) return syncDispute(escrow.id)
      status = 'refunded'
      ;({ data, error } = await save({
        stripe_release_status: REFUND_FAILED,
        notes: `${notes} Ponudba ima že novo plačilo, zato denar vrnite ročno. Stripe drugega vračila na isto kartico morda ne dovoli.`,
      }))
    }
    if (error) throw new Error(`[ESCROW] failed refund: ${error.message}`)
    if (!data?.length) return
    console.error(`[ESCROW] refund ${refund.id} of ${escrow.id} failed after it had succeeded`)
    await writeAuditLog({
      transactionId: escrow.id,
      eventType: status === 'disputed' ? 'dispute_opened' : status,
      actor: 'system',
      statusBefore: 'refunded',
      statusAfter: status,
      amountCents: escrow.amount_total_cents,
      metadata: { reason: 'refund_failed', refundId: refund.id },
    })
  }
  // Also when an earlier delivery of the event died after the update above
  await syncDispute(escrow.id)
}

/** An admin has repeated the failed refund of a closed escrow in Stripe. */
export async function refundRepeated(escrow: any): Promise<void> {
  if (escrow.status === 'refunded' && escrow.stripe_release_status === REFUND_FAILED) {
    const refund = await confirmedRefund(escrow)
    if (!refund) return
    const { error } = await supabaseAdmin
      .from('escrow_transactions')
      .update({ stripe_release_status: 'refund', stripe_refund_id: refund.refundId, refunded_at: new Date().toISOString(), notes: null })
      .eq('id', escrow.id)
      .eq('status', 'refunded')
      .eq('stripe_release_status', REFUND_FAILED)
    if (error) throw new Error(`[ESCROW] repeated refund: ${error.message}`)
  }
  await syncDispute(escrow.id)
}

/** Cancels the authorisation, or refunds the charge if it was already captured. */
async function returnMoney(escrow: any): Promise<{ refundId: string | null; confirmed: boolean }> {
  const pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  // Money that was taken back in full is no obstacle to a refund
  if (await findTransfer(escrow, pi, await payoutAccount(escrow.partner_id), true)) {
    throw new EscrowError('Izvajalec je že izplačan. Najprej je treba v Stripu razveljaviti izplačilo.', 409)
  }

  if (pi.status === 'canceled') return { refundId: null, confirmed: true }
  if (pi.status !== 'succeeded') {
    const cancelled = await stripe.paymentIntents.cancel(pi.id, { cancellation_reason: 'requested_by_customer' })
    return { refundId: null, confirmed: cancelled.status === 'canceled' }
  }

  const before = await refundsOf(pi)
  if (before.requested) return { refundId: before.live[0].id, confirmed: before.confirmed }

  // This claim already made its refund and the whole amount is still not on its way. Stripe
  // would replay its old answer for the same key, so an admin decides again, with a new claim.
  const mine = before.all.find((r) =>
    r.metadata?.escrow_id === escrow.id && r.metadata?.lock_version === String(escrow.lock_version))
  if (mine) {
    throw new EscrowError(`Celoten znesek ni bil vrnjen (Stripe: vračilo ${mine.id}, ${mine.failure_reason ?? mine.status}).`, 402)
  }

  try {
    const refund = await stripe.refunds.create(
      {
        payment_intent: pi.id,
        reason: 'requested_by_customer',
        metadata: { escrow_id: escrow.id, lock_version: String(escrow.lock_version) },
      },
      { idempotencyKey: `escrow-refund:${escrow.id}:${escrow.lock_version}` },
    )
    if (refund.status === 'failed' || refund.status === 'canceled') {
      throw new EscrowError(`Vračilo ni uspelo (Stripe: ${refund.failure_reason ?? refund.status}).`, 402)
    }
    // Together with earlier partial refunds, which may still be pending
    const returned = [...before.live, refund].filter((r) => r.status === 'succeeded').reduce((sum, r) => sum + r.amount, 0)
    return { refundId: refund.id, confirmed: returned >= pi.amount_received }
  } catch (err: any) {
    // Somebody was faster; the next check reads whether that refund succeeded
    if (err?.code === 'charge_already_refunded') return { refundId: null, confirmed: false }
    throw err
  }
}

async function finalize(escrow: any, status: 'released' | 'refunded', from: EscrowStatus, ctx: SettlementContext, fields: Record<string, unknown>) {
  const { data, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({ ...fields, status, notes: null })
    .eq('id', escrow.id)
    .eq('status', CLAIMED[from])
    .select('id')
  if (error) throw new Error(`[ESCROW] finalize: ${error.message}`)

  if (!data?.length) {
    // Stripe's webhook for the same money can be faster than this response
    const current = (await getEscrowTransaction(escrow.id))?.status
    if (current !== status) throw new Error(`[ESCROW] finalize: ${escrow.id} is '${current}', expected '${status}'`)
    // It is in the audit log already; only a person's decision adds something
    if (ctx.actor === 'system') return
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

async function unclaim(escrow: any, from: EscrowStatus, note: string, to: EscrowStatus = from, release?: 'review') {
  const { error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({ status: to, notes: note.slice(0, 500), ...(release && { stripe_release_status: release }) })
    .eq('id', escrow.id)
    .eq('status', CLAIMED[from])
  // Not fatal: the cron resumes the claimed row
  if (error) console.error(`[ESCROW] unclaim of ${escrow.id} failed:`, error.message)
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
    title: 'Sredstva nakazana na vaš Stripe račun 💶',
    message: `Na vaš Stripe račun smo nakazali €${(escrow.payout_cents / 100).toFixed(2)}. Izplačilo na bančni račun izvede Stripe.`,
    link: '/obrtnik/ponudbe',
    metadata: { escrowId: escrow.id, payoutCents: escrow.payout_cents },
  }).catch((err: unknown) => console.error('[ESCROW] placilo_prejeto notification failed:', err))
}

/**
 * Brings the escrow in line with its PaymentIntent. Used by the webhooks and by
 * the reconciliation cron, for a payment that Supabase has not heard about.
 */
export async function syncEscrowWithPaymentIntent(
  pi: Pick<Stripe.PaymentIntent, 'id' | 'status'>,
  source: string,
): Promise<{ applied: boolean; reason?: 'missing_local_payment' | 'nothing_to_do' }> {
  const escrow = await getEscrowByPaymentIntent(pi.id)
  if (!escrow) return { applied: false, reason: 'missing_local_payment' }

  let next: { status: EscrowStatus; from: EscrowStatus[]; fields: Record<string, unknown> } | null = null
  if (pi.status === 'requires_capture' || pi.status === 'succeeded') {
    // Only from pending. 'succeeded' also arrives in the middle of a release and
    // must not take the claim away from it.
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
    eventType: next.status as 'paid' | 'cancelled',
    actor: 'system',
    statusBefore: escrow.status as EscrowStatus,
    statusAfter: next.status,
    amountCents: escrow.amount_total_cents,
    metadata: { source, stripeStatus: pi.status },
  })
  return { applied: true }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** The first request with this key has no answer yet. */
const isStillRunning = (err: unknown) => (err as { code?: string } | null)?.code === 'idempotency_key_in_use'

/** The key was used before with another account or amount: somebody changed the terms in between. */
function isKeyReusedDifferently(err: unknown): boolean {
  return (err as { type?: string } | null)?.type === 'StripeIdempotencyError' && !isStillRunning(err)
}

/** True when it is certain that Stripe did not carry the operation out. */
function isDefinitive(err: unknown): boolean {
  if (err instanceof EscrowError) return true
  if (isStillRunning(err)) return false
  const type = (err as { type?: string } | null)?.type
  return !!type?.startsWith('Stripe') && type !== 'StripeConnectionError' && type !== 'StripeAPIError'
}
