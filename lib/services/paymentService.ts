/**
 * Payment Service - creates the escrow payment for an accepted offer.
 *
 * What happens to the money later (release, refund, recovery) is in
 * escrowSettlement.ts.
 */

import type Stripe from 'stripe'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { calculateEscrow } from '@/lib/stripe/escrow'
import { stripe } from '@/lib/stripe/client'
import { getEscrowTransaction, writeAuditLog } from '@/lib/escrow'
import { sendNotification } from '@/lib/notifications'
import { canAcceptNewEscrowPayment } from '@/lib/payments/liveGuard'
import { paymentStage, type PaymentStage } from '@/lib/payments/stage'
import { syncEscrowWithPaymentIntent } from './escrowSettlement'
import { ServiceError } from './serviceError'

export interface EscrowPayment {
  escrowId: string
  paymentIntentId: string
  clientSecret: string | null
  amount: number
  commissionCents: number
  payoutCents: number
  currency: 'eur'
}

/** What the payment page shows. Everything comes from the database and Stripe. */
export interface CheckoutView {
  /**
   * open: can be paid now. started: a payment was opened, the card is not authorised.
   * blocked: cannot be paid, see reason. Otherwise where the money is.
   */
  state: 'open' | 'started' | 'blocked' | Exclude<PaymentStage, 'accepted'>
  reason?: string
  /** An earlier authorisation of this offer expired or was cancelled */
  expired: boolean
  title: string
  craftsmanName: string
  isEstimate: boolean
  amountCents: number
  commissionCents: number
  payoutCents: number
}

export const paymentService = {
  /**
   * Payment for an accepted ponudba. The amount, the craftsman and the commission
   * come from the database, never from the caller. expectedCents is what the customer
   * saw; it is only compared.
   *
   * Calling it again returns the same open payment, so a repeated click or a
   * reloaded page does not authorise the card twice.
   */
  async createPaymentIntent(userId: string, ponudbaId: string, userEmail: string, expectedCents?: number): Promise<EscrowPayment> {
    const offer = await loadOffer(userId, ponudbaId)
    if (offer.amount < 100) throw new ServiceError('Ponudba nima zneska za plačilo', 'VALIDATION', 400)
    if (!userEmail) throw new ServiceError('Manjka e-naslov plačnika', 'VALIDATION', 400)
    if (expectedCents !== undefined && expectedCents !== offer.amount) {
      throw new ServiceError('Znesek ponudbe se je spremenil. Osvežite stran.', 'CONFLICT', 409)
    }

    const { open, current, count } = await currentEscrow(ponudbaId)
    if (open) {
      if (open.status !== 'pending') throw new ServiceError('Ta ponudba je že plačana', 'CONFLICT', 409)
      if (current!.status === 'processing') throw new ServiceError('Plačilo je v obdelavi. Počakajte na potrditev.', 'CONFLICT', 409)
      assertSamePayment(open, current!, offer)
      if (!(await isPayoutReady(offer.craftsman.stripe_account_id))) throw notReady()
      return toPayment(open, current!)
    }

    // The only place where an escrow payment is created
    if (!canAcceptNewEscrowPayment()) {
      throw new ServiceError('Plačilo prek LiftGO še ni na voljo.', 'PAYMENTS_DISABLED', 503)
    }
    if (offer.cancelled) throw new ServiceError(CANCELLED, 'VALIDATION', 400)
    if (!(await isPayoutReady(offer.craftsman.stripe_account_id))) throw notReady()

    const { commissionRate, commissionCents, payoutCents } = offer.fees
    const pi = await askStripe(() => stripe.paymentIntents.create({
      amount: offer.amount,
      currency: 'eur',
      // Only cards: other methods hold the money for a different time or not at all
      payment_method_types: ['card'],
      capture_method: 'manual', // authorised now, collected at the release
      receipt_email: userEmail,
      transfer_group: ponudbaId,
      description: `LiftGO - Povpraševanje ${offer.povprasevanjeId}`,
      metadata: {
        platform: 'liftgo',
        povprasevanje_id: offer.povprasevanjeId,
        ponudba_id: ponudbaId,
        commission_amount: String(commissionCents),
      },
      // Two parallel requests get the same PaymentIntent; a payment after a
      // cancelled one gets a new one
    }, { idempotencyKey: `escrow-create:${ponudbaId}:${offer.amount}:${count}` }))

    const { data: escrow, error: insertError } = await supabaseAdmin
      .from('escrow_transactions')
      .insert({
        inquiry_id: offer.povprasevanjeId,
        ponudba_id: ponudbaId,
        user_id: userId,
        partner_id: offer.obrtnikId,
        customer_email: userEmail,
        amount_total_cents: offer.amount,
        commission_rate: commissionRate,
        commission_cents: commissionCents,
        payout_cents: payoutCents,
        stripe_payment_intent_id: pi.id,
        status: 'pending',
        description: offer.title.slice(0, 500) || null,
      })
      .select('id')
      .single()

    if (insertError || !escrow) {
      // A parallel request saved it first, or the answer of the database was lost
      const { data: winner } = await supabaseAdmin
        .from('escrow_transactions')
        .select('*')
        .eq('stripe_payment_intent_id', pi.id)
        .maybeSingle()
      if (winner?.status === 'pending') return toPayment(winner, pi)
      // Not cancelled: nobody has its client secret, so it cannot be authorised, and
      // the next attempt gets the same PaymentIntent from Stripe and records it.
      console.error('[paymentService] PaymentIntent not recorded:', pi.id, insertError?.message)
      throw new ServiceError('Plačila ni bilo mogoče shraniti. Poskusite znova.', 'DB_ERROR', 500)
    }

    await writeAuditLog({
      transactionId: escrow.id,
      eventType: 'created',
      actor: 'customer',
      actorId: userId,
      statusBefore: null,
      statusAfter: 'pending',
      amountCents: offer.amount,
      metadata: { paymentIntentId: pi.id },
    })
    sendNotification({
      userId,
      type: 'placilo_zahtevano',
      title: 'Zahtevano plačilo',
      message: `Plačilo v višini €${(offer.amount / 100).toFixed(2)} čaka na vašo potrditev.`,
      link: `/povprasevanja/${offer.povprasevanjeId}`,
      metadata: { escrowId: escrow.id, amountCents: offer.amount },
    }).catch((err: unknown) => console.error('[paymentService] placilo_zahtevano notification failed:', err))

    return toPayment(
      { id: escrow.id, amount_total_cents: offer.amount, commission_cents: commissionCents, payout_cents: payoutCents }, pi)
  },

  /** State of the payment for its owner, checked with Stripe. Creates nothing and returns no secrets. */
  async getCheckout(userId: string, ponudbaId: string): Promise<CheckoutView> {
    const offer = await loadOffer(userId, ponudbaId)
    const { open, current, last } = await currentEscrow(ponudbaId)
    const view = {
      expired: !open && last?.status === 'cancelled',
      title: offer.title,
      craftsmanName: offer.craftsman.business_name ?? 'Izvajalec',
      isEstimate: offer.priceType === 'ocena',
      amountCents: open?.amount_total_cents ?? offer.amount,
      commissionCents: open?.commission_cents ?? offer.fees.commissionCents,
      payoutCents: open?.payout_cents ?? offer.fees.payoutCents,
    }
    if (open && open.status !== 'pending') {
      return { ...view, state: paymentStage(open) as Exclude<PaymentStage, 'accepted'> }
    }
    if (current?.status === 'processing') return { ...view, state: 'processing' }
    if (offer.amount < 100) return { ...view, state: 'blocked', reason: 'Ponudba nima končnega zneska, zato je še ni mogoče plačati. Dogovorite se z mojstrom.' }
    if (!open && offer.cancelled) return { ...view, state: 'blocked', reason: CANCELLED }
    if (!open && !canAcceptNewEscrowPayment()) return { ...view, state: 'blocked', reason: 'Plačilo prek LiftGO še ni na voljo.' }
    if (!(await isPayoutReady(offer.craftsman.stripe_account_id))) return { ...view, state: 'blocked', reason: NOT_READY }
    return { ...view, state: open ? 'started' : 'open' }
  },
}

const CANCELLED = 'Povpraševanje je preklicano, zato ponudbe ni mogoče plačati.'
const NOT_READY = 'Mojster še nima urejenega računa za prejem plačil, zato ponudbe še ni mogoče plačati. Vaša kartica ni bila bremenjena.'
const notReady = () => new ServiceError(NOT_READY, 'CRAFTSMAN_NOT_READY', 409)

/** The accepted offer, only for the customer who owns the inquiry. */
async function loadOffer(userId: string, ponudbaId: string) {
  const { data: ponudba, error } = await supabaseAdmin
    .from('ponudbe')
    .select('id, status, price_estimate, price_type, obrtnik_id, povprasevanje_id, povprasevanja:povprasevanje_id(id, narocnik_id, title, status)')
    .eq('id', ponudbaId)
    .maybeSingle()

  // 22P02: not a UUID, so there is no such offer
  if (error && error.code !== '22P02') throw new ServiceError('Ponudbe ni bilo mogoče prebrati', 'DB_ERROR', 500)
  const povprasevanje = ponudba?.povprasevanja as unknown as { narocnik_id: string; title: string; status?: string } | null
  // The same answer for a missing and for someone else's offer
  if (!ponudba || povprasevanje?.narocnik_id !== userId || ponudba.obrtnik_id === userId) {
    throw new ServiceError('Ponudba not found', 'NOT_FOUND', 404)
  }

  const [{ data: profile, error: profileError }, { data: craftsman, error: craftsmanError }] = await Promise.all([
    supabaseAdmin.from('profiles').select('role').eq('id', userId).maybeSingle(),
    supabaseAdmin
      .from('obrtnik_profiles')
      .select('subscription_tier, business_name, stripe_account_id')
      .eq('id', ponudba.obrtnik_id)
      .maybeSingle(),
  ])
  if (profileError) throw new ServiceError('Uporabnika ni bilo mogoče preveriti', 'DB_ERROR', 500)
  if (profile?.role === 'obrtnik') throw new ServiceError('Ponudbo lahko plača samo naročnik.', 'FORBIDDEN', 403)
  if (ponudba.status !== 'sprejeta') throw new ServiceError('Ponudba must be accepted first', 'VALIDATION', 400)
  if (craftsmanError || !craftsman) throw new ServiceError('Izvajalca ni bilo mogoče prebrati', 'DB_ERROR', 500)

  const amount = Math.round((ponudba.price_estimate ?? 0) * 100)
  const paidPlan = !!craftsman.subscription_tier && craftsman.subscription_tier !== 'start'
  return {
    amount,
    fees: calculateEscrow(amount, paidPlan ? 'pro' : 'start'),
    priceType: ponudba.price_type,
    obrtnikId: ponudba.obrtnik_id,
    povprasevanjeId: ponudba.povprasevanje_id,
    title: povprasevanje.title ?? '',
    cancelled: povprasevanje.status === 'preklicano',
    craftsman,
  }
}

/**
 * The payment of the offer that is not over, brought in line with Stripe first: a webhook
 * can be late or lost, and an expired authorisation must not block a new payment.
 */
async function currentEscrow(ponudbaId: string) {
  const { data, error } = await supabaseAdmin
    .from('escrow_transactions')
    .select('*')
    .eq('ponudba_id', ponudbaId)
    .order('created_at', { ascending: false })
  if (error) throw new ServiceError('Plačila ni bilo mogoče preveriti', 'DB_ERROR', 500)
  const rows: any[] = data ?? []
  const isOver = (e: any) => ['cancelled', 'refunded'].includes(e.status)
  const open = rows.find((e) => !isOver(e))
  const state = { last: rows[0], count: rows.length, open, current: undefined as Stripe.PaymentIntent | undefined }

  const authorisationOnly = open?.status === 'pending' || (open?.status === 'paid' && open.stripe_capture_status !== 'captured')
  if (!authorisationOnly) return state

  state.current = await askStripe(() => stripe.paymentIntents.retrieve(open.stripe_payment_intent_id))
  await syncEscrowWithPaymentIntent(state.current, 'checkout')
  // By id and not with the query above: while a page renders, Next.js answers a repeated
  // identical request from memory, which is the state before the change
  const fresh = await getEscrowTransaction(open.id)
  if (state.last.id === open.id) state.last = fresh
  state.open = fresh && !isOver(fresh) ? fresh : undefined
  return state
}

/** The PaymentIntent, the escrow and the offer must belong together before its secret is given out. */
function assertSamePayment(escrow: any, pi: Stripe.PaymentIntent, offer: { amount: number; obrtnikId: string }) {
  const same = pi.id === escrow.stripe_payment_intent_id && pi.metadata?.ponudba_id === escrow.ponudba_id &&
    pi.currency === 'eur' && pi.amount === escrow.amount_total_cents && escrow.amount_total_cents === offer.amount &&
    escrow.partner_id === offer.obrtnikId
  if (same) return
  console.error('[paymentService] Payment does not match its offer:', escrow.id)
  throw new ServiceError('Plačilo se ne ujema s ponudbo. Obrnite se na podporo LiftGO.', 'CONFLICT', 409)
}

/**
 * Whether the craftsman can be paid, asked at Stripe because our copy can be old. The same
 * rule as isPayoutReady in lib/stripe/connect.ts of PR #871; use that one after its merge.
 */
async function isPayoutReady(accountId: string | null): Promise<boolean> {
  if (!accountId) return false
  try {
    const account = await stripe.accounts.retrieve(accountId)
    return account.details_submitted === true && account.payouts_enabled === true && account.capabilities?.transfers === 'active'
  } catch (err) {
    // The account was closed or belongs to another platform
    if (['StripePermissionError', 'StripeInvalidRequestError'].includes((err as { type?: string })?.type ?? '')) return false
    throw stripeFailure(err)
  }
}

async function askStripe<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    throw stripeFailure(err)
  }
}

/** Stripe errors can carry the whole payment with its client secret, so only these fields are logged. */
function stripeFailure(err: unknown) {
  const { type, code, requestId } = (err ?? {}) as { type?: string; code?: string; requestId?: string }
  console.error('[paymentService] Stripe:', { type, code, requestId })
  return new ServiceError('Stripe trenutno ni dosegljiv. Poskusite znova, kartica ne bo bremenjena dvakrat.', 'STRIPE_UNAVAILABLE', 503)
}

const toPayment = (
  escrow: { id: string; amount_total_cents: number; commission_cents: number; payout_cents: number }, pi: Stripe.PaymentIntent,
): EscrowPayment => ({
  escrowId: escrow.id,
  paymentIntentId: pi.id,
  clientSecret: pi.client_secret,
  amount: escrow.amount_total_cents,
  commissionCents: escrow.commission_cents,
  payoutCents: escrow.payout_cents,
  currency: 'eur',
})
