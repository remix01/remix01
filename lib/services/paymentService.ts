/**
 * Payment Service - creates the escrow payment for an accepted offer.
 *
 * What happens to the money later (release, refund, recovery) is in
 * escrowSettlement.ts.
 */

import { supabaseAdmin } from '@/lib/supabase-admin'
import { calculateEscrow } from '@/lib/stripe/escrow'
import { stripe } from '@/lib/stripe/client'
import { writeAuditLog } from '@/lib/escrow'
import { sendNotification } from '@/lib/notifications'
import { canAcceptNewEscrowPayment } from '@/lib/payments/liveGuard'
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

export const paymentService = {
  /**
   * Payment for an accepted ponudba. The amount, the craftsman and the commission
   * come from the database, never from the caller.
   *
   * Calling it again returns the same open payment, so a repeated click or a
   * reloaded page does not authorise the card twice.
   */
  async createPaymentIntent(userId: string, ponudbaId: string, userEmail: string): Promise<EscrowPayment> {
    const { data: ponudba, error } = await supabaseAdmin
      .from('ponudbe')
      .select('id, status, price_estimate, obrtnik_id, povprasevanje_id, povprasevanja:povprasevanje_id(id, narocnik_id, title)')
      .eq('id', ponudbaId)
      .maybeSingle()

    if (error) throw new ServiceError('Ponudbe ni bilo mogoče prebrati', 'DB_ERROR', 500)
    const povprasevanje = ponudba?.povprasevanja as unknown as { narocnik_id: string; title: string } | null
    // The same answer for a missing and for someone else's offer
    if (!ponudba || povprasevanje?.narocnik_id !== userId) {
      throw new ServiceError('Ponudba not found', 'NOT_FOUND', 404)
    }
    if (ponudba.status !== 'sprejeta') {
      throw new ServiceError('Ponudba must be accepted first', 'VALIDATION', 400)
    }
    const amount = Math.round((ponudba.price_estimate ?? 0) * 100)
    if (amount < 100) throw new ServiceError('Ponudba nima zneska za plačilo', 'VALIDATION', 400)
    if (!userEmail) throw new ServiceError('Manjka e-naslov plačnika', 'VALIDATION', 400)

    const { data: previous, error: previousError } = await supabaseAdmin
      .from('escrow_transactions')
      .select('*')
      .eq('ponudba_id', ponudbaId)
      .order('created_at', { ascending: false })
    if (previousError) throw new ServiceError('Plačila ni bilo mogoče preveriti', 'DB_ERROR', 500)

    const open = previous?.find((e: any) => !['cancelled', 'refunded'].includes(e.status))
    if (open) return existingPayment(open)

    // The only place where an escrow payment is created
    if (!canAcceptNewEscrowPayment()) {
      throw new ServiceError('Plačilo prek LiftGO še ni na voljo.', 'PAYMENTS_DISABLED', 503)
    }

    const { data: craftsman, error: craftsmanError } = await supabaseAdmin
      .from('obrtnik_profiles')
      .select('subscription_tier')
      .eq('id', ponudba.obrtnik_id)
      .maybeSingle()
    if (craftsmanError || !craftsman) throw new ServiceError('Izvajalca ni bilo mogoče prebrati', 'DB_ERROR', 500)

    const paidPlan = !!craftsman.subscription_tier && craftsman.subscription_tier !== 'start'
    const { commissionRate, commissionCents, payoutCents } = calculateEscrow(amount, paidPlan ? 'pro' : 'start')

    const pi = await stripe.paymentIntents.create({
      amount,
      currency: 'eur',
      capture_method: 'manual', // authorised now, collected at the release
      receipt_email: userEmail,
      transfer_group: ponudbaId,
      description: `LiftGO - Povpraševanje ${ponudba.povprasevanje_id}`,
      metadata: {
        platform: 'liftgo',
        povprasevanje_id: ponudba.povprasevanje_id,
        ponudba_id: ponudbaId,
        commission_amount: String(commissionCents),
      },
      // Two parallel requests get the same PaymentIntent; a payment after a
      // cancelled one gets a new one
    }, { idempotencyKey: `escrow-create:${ponudbaId}:${amount}:${previous?.length ?? 0}` })

    const { data: escrow, error: insertError } = await supabaseAdmin
      .from('escrow_transactions')
      .insert({
        inquiry_id: ponudba.povprasevanje_id,
        ponudba_id: ponudbaId,
        user_id: userId,
        partner_id: ponudba.obrtnik_id,
        customer_email: userEmail,
        amount_total_cents: amount,
        commission_rate: commissionRate,
        commission_cents: commissionCents,
        payout_cents: payoutCents,
        stripe_payment_intent_id: pi.id,
        status: 'pending',
        description: povprasevanje.title?.slice(0, 500) ?? null,
      })
      .select('id')
      .single()

    if (insertError?.code === '23505') {
      // The parallel request saved it first
      const { data: winner } = await supabaseAdmin
        .from('escrow_transactions')
        .select('*')
        .eq('stripe_payment_intent_id', pi.id)
        .maybeSingle()
      if (winner) return existingPayment(winner)
    }
    if (insertError || !escrow) {
      // Without a local record nobody could release or refund it
      await stripe.paymentIntents.cancel(pi.id).catch((err) =>
        console.error('[paymentService] Unrecorded PaymentIntent not cancelled:', pi.id, err))
      throw new ServiceError('Plačila ni bilo mogoče shraniti', 'DB_ERROR', 500)
    }

    await writeAuditLog({
      transactionId: escrow.id,
      eventType: 'created',
      actor: 'customer',
      actorId: userId,
      statusBefore: null,
      statusAfter: 'pending',
      amountCents: amount,
      metadata: { paymentIntentId: pi.id },
    })
    sendNotification({
      userId,
      type: 'placilo_zahtevano',
      title: 'Zahtevano plačilo',
      message: `Plačilo v višini €${(amount / 100).toFixed(2)} čaka na vašo potrditev.`,
      link: `/povprasevanja/${ponudba.povprasevanje_id}`,
      metadata: { escrowId: escrow.id, amountCents: amount },
    }).catch((err: unknown) => console.error('[paymentService] placilo_zahtevano notification failed:', err))

    return {
      escrowId: escrow.id,
      paymentIntentId: pi.id,
      clientSecret: pi.client_secret,
      amount,
      commissionCents,
      payoutCents,
      currency: 'eur',
    }
  },
}

async function existingPayment(escrow: any): Promise<EscrowPayment> {
  if (escrow.status !== 'pending') {
    throw new ServiceError('Ta ponudba je že plačana', 'CONFLICT', 409)
  }
  const pi = await stripe.paymentIntents.retrieve(escrow.stripe_payment_intent_id)
  return {
    escrowId: escrow.id,
    paymentIntentId: pi.id,
    clientSecret: pi.client_secret,
    amount: escrow.amount_total_cents,
    commissionCents: escrow.commission_cents,
    payoutCents: escrow.payout_cents,
    currency: 'eur',
  }
}
