import { NextRequest, NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { stripe } from '@/lib/stripe'
import { z } from 'zod'
import { sendEmail } from '@/lib/email/sender'

const resolveSchema = z.object({
  resolution: z.enum(['release_to_craftworker', 'refund_to_customer', 'split']),
  splitPct: z.number().min(0).max(100).optional(),
  reason: z.string().min(10),
})

interface RouteContext {
  params: Promise<{ jobId: string }>
}

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    // Verify admin
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: admin, error: adminError } = await supabaseAdmin
      .from('admin_users')
      .select('*')
      .eq('auth_user_id', user.id)
      .eq('aktiven', true)
      .maybeSingle()

    if (adminError || !admin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { jobId } = await context.params
    const body = await request.json()
    const { resolution, splitPct, reason } = resolveSchema.parse(body)

    // Fetch job and payment (no user joins — two FKs to user cause Supabase type ambiguity)
    const { data: job, error: jobError } = await supabaseAdmin
      .from('job')
      .select('*, payment:payment_id(*)')
      .eq('id', jobId)
      .single()

    if (jobError || !job || !job.payment || job.status !== 'DISPUTED') {
      return NextResponse.json(
        { error: 'Job not found or not in disputed state' },
        { status: 404 }
      )
    }

    // Fetch customer, craftworker, and craftworker_profile as separate typed queries
    const [customerResult, craftworkerResult, craftworkerProfileResult] = await Promise.all([
      supabaseAdmin.from('user').select('id, name, email').eq('id', job.customer_id ?? '').maybeSingle(),
      job.craftworker_id
        ? supabaseAdmin.from('user').select('id, name, email').eq('id', job.craftworker_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      job.craftworker_id
        ? supabaseAdmin.from('craftworker_profile').select('stripe_account_id').eq('user_id', job.craftworker_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ])

    const customer = customerResult.data
    const craftworker = craftworkerResult.data
    const craftworkerProfile = craftworkerProfileResult.data

    if (!customer) {
      return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
    }

    const payment = job.payment
    if (payment.stripe_transfer_id) {
      return NextResponse.json({ error: 'Craftworker was already paid, check the transfer in Stripe' }, { status: 409 })
    }
    const netAmount = Number(payment.amount) - Number(payment.platform_fee)

    let customerRefund = 0
    let craftworkerPayout = 0

    // Calculate amounts based on resolution type
    if (resolution === 'refund_to_customer') {
      customerRefund = Number(payment.amount)
    } else if (resolution === 'release_to_craftworker') {
      craftworkerPayout = netAmount
    } else if (resolution === 'split') {
      if (!splitPct) {
        return NextResponse.json({ error: 'Split percentage required' }, { status: 400 })
      }
      customerRefund = (netAmount * splitPct) / 100
      craftworkerPayout = (netAmount * (100 - splitPct)) / 100
    }

    const refundCents = Math.round(customerRefund * 100)
    const payoutCents = Math.round(craftworkerPayout * 100)
    const account = craftworkerProfile?.stripe_account_id
    const stop = (error: string) => NextResponse.json({ error }, { status: 409 })

    // Nothing is marked as settled that Stripe cannot confirm, so check before moving money
    if (!payment.stripe_payment_intent_id) return stop('Payment has no Stripe reference')
    if (payoutCents > 0 && !account) return stop('Craftworker has no Stripe account')

    // Execute Stripe transactions
    try {
      const intent = await stripe.paymentIntents.retrieve(payment.stripe_payment_intent_id, { expand: ['latest_charge'] })
      const charge = intent.latest_charge as Stripe.Charge | null
      if (intent.status !== 'succeeded' || intent.currency !== 'eur') return stop(`Stripe payment is ${intent.status} (${intent.currency})`)
      if (charge?.transfer) return stop('The craftworker was already paid with the charge, check it in Stripe')
      if (refundCents + payoutCents > intent.amount_received) return stop('The amounts exceed the Stripe payment')

      // What an earlier attempt already did
      const group = `legacy-payment:${payment.id}`
      const [{ data: refunds, has_more: moreRefunds }, { data: transfers, has_more: moreTransfers }] = await Promise.all([
        stripe.refunds.list({ payment_intent: intent.id, limit: 100 }),
        stripe.transfers.list({ transfer_group: group, limit: 100 }),
      ])
      const doneRefunds = refunds.filter((r) => r.status !== 'failed' && r.status !== 'canceled')
      let refund: Stripe.Refund | undefined = doneRefunds[0]
      let transfer: Stripe.Transfer | undefined = transfers[0]
      if (moreRefunds || moreTransfers || doneRefunds.length > 1 || transfers.length > 1 ||
        (refund && refund.amount !== refundCents) ||
        (transfer && (transfer.amount !== payoutCents || transfer.amount_reversed > 0 || transfer.currency !== 'eur' || transfer.destination !== account))) {
        return stop('Stripe already has another refund or transfer for this payment, check it by hand')
      }

      if (refundCents > 0 && !refund) {
        refund = await stripe.refunds.create({
          payment_intent: intent.id,
          amount: refundCents,
        }, { idempotencyKey: `dispute-refund:${payment.id}` })
      }
      if (refundCents > 0 && refund?.status !== 'succeeded') {
        return stop(`Stripe has not confirmed the refund (${refund?.status}), try again later`)
      }

      if (payoutCents > 0 && !transfer) {
        transfer = await stripe.transfers.create({
          amount: payoutCents,
          currency: 'eur',
          destination: account!,
          transfer_group: group,
          metadata: {
            jobId: job.id,
            resolution: 'dispute_resolved',
          }
        }, { idempotencyKey: `dispute-transfer:${payment.id}` })
      }

      // Released only with a transfer; money that went only to the customer is a refund
      const now = new Date().toISOString()
      const { error: paymentError } = await supabaseAdmin
        .from('payment')
        .update({
          ...(transfer
            ? { status: 'RELEASED', released_at: now, stripe_transfer_id: transfer.id }
            : { status: 'REFUNDED' }),
          ...(refund && { refunded_at: now }),
          dispute_reason: reason,
        })
        .eq('id', payment.id)
      if (paymentError) throw new Error('Database update failed')

      const { error: jobUpdateError } = await supabaseAdmin
        .from('job')
        .update({
          status: transfer ? 'COMPLETED' : 'CANCELLED',
          completed_at: now,
        })
        .eq('id', jobId)
      if (jobUpdateError) throw new Error('Database update failed')

      // Send emails to both parties
      const emailContent = `
        <h2>Spor rešen</h2>
        <p>Spoštovani,</p>
        <p>Spor za projekt "${job.title}" je bil rešen.</p>
        <h3>Odločitev:</h3>
        <p><strong>${
          resolution === 'refund_to_customer' ? 'Vračilo stranki' :
          resolution === 'release_to_craftworker' ? 'Sprostitev obrtniku' :
          `Razdelitev (${splitPct!}% / ${100 - splitPct!}%)`
        }</strong></p>
        <h3>Obrazložitev:</h3>
        <p>${reason}</p>
        <h3>Končni zneski:</h3>
        <ul>
          <li>Stranka (${customer.name}): €${customerRefund.toFixed(2)}</li>
          <li>Obrtnik (${craftworker?.name ?? ''}): €${craftworkerPayout.toFixed(2)}</li>
        </ul>
        <p>Lep pozdrav,<br/>LiftGO Tim</p>
      `

      await Promise.all([
        sendEmail(customer.email, {
          subject: `Spor rešen: ${job.title}`,
          html: emailContent,
        }),
        craftworker && sendEmail(craftworker.email, {
          subject: `Spor rešen: ${job.title}`,
          html: emailContent,
        })
      ])

      return NextResponse.json({ success: true })
    } catch (stripeError) {
      console.error('[API] Stripe transaction failed:', stripeError)
      return NextResponse.json(
        { error: 'Payment processing failed' },
        { status: 500 }
      )
    }
  } catch (error) {
    console.error('[API] Failed to resolve dispute:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
