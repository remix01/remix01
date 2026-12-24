import { supabaseAdmin } from '@/lib/supabase-admin'
import { stripe } from '@/lib/stripe/client'
import { syncEscrowWithPaymentIntent } from '@/lib/services/escrowSettlement'

/**
 * Finds payments whose webhook was lost: authorised in Stripe but 'pending' here,
 * or cancelled/expired in Stripe but still open here. One failing row does not
 * stop the others.
 */
export async function reconcilePayments(limit = 100) {
  const { data: rows, error } = await supabaseAdmin
    .from('escrow_transactions')
    .select('id, status, stripe_payment_intent_id')
    .in('status', ['pending', 'paid', 'disputed'])
    .not('stripe_payment_intent_id', 'is', null)
    .order('updated_at', { ascending: true })
    .limit(limit)

  if (error) throw new Error(`reconcile query failed: ${error.message}`)

  const results: Array<{ paymentId: string; reconciled: boolean; reason?: string }> = []
  for (const row of rows ?? []) {
    try {
      const pi = await stripe.paymentIntents.retrieve(row.stripe_payment_intent_id!)
      const outcome = await syncEscrowWithPaymentIntent(pi, 'reconciliation')
      results.push({ paymentId: row.id, reconciled: outcome.applied, reason: outcome.reason })
    } catch (err) {
      results.push({ paymentId: row.id, reconciled: false, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return results
}
