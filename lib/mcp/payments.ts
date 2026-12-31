import Stripe from 'stripe'

// Lazy-initialize to avoid crash during build when STRIPE_SECRET_KEY is absent
let _stripe: Stripe | null = null
function getStripe(): Stripe {
  if (!_stripe) {
    const key = process.env.STRIPE_SECRET_KEY
    if (!key) throw new Error('[payments] STRIPE_SECRET_KEY is not configured')
    _stripe = new Stripe(key, { apiVersion: '2024-06-20' as any })
  }
  return _stripe
}

/**
 * Get payment status
 */
export async function getPaymentStatus(
  paymentIntentId: string
): Promise<{ status: string; error?: string }> {
  try {
    const paymentIntent = await getStripe().paymentIntents.retrieve(
      paymentIntentId
    )
    return { status: paymentIntent.status }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    console.error('[payments] getPaymentStatus error:', errorMessage)
    return { status: 'unknown', error: errorMessage }
  }
}

/**
 * Get Stripe account balance for obrtnik
 */
export async function getAccountBalance(
  stripeAccountId: string
): Promise<{ available: number; pending: number; error?: string }> {
  try {
    const balance = await getStripe().balance.retrieve({
      stripeAccount: stripeAccountId,
    })

    const available =
      balance.available.find((b) => b.currency === 'eur')?.amount || 0
    const pending =
      balance.pending.find((b) => b.currency === 'eur')?.amount || 0

    return { available, pending }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    console.error('[payments] getAccountBalance error:', errorMessage)
    return { available: 0, pending: 0, error: errorMessage }
  }
}

export default {
  getPaymentStatus,
  getAccountBalance,
}
