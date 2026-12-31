import Stripe from 'stripe'
import { supabaseAdmin } from '@/lib/supabase-admin'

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
 * Create Stripe Connect account for obrtnik
 */
export async function createObrtnikStripeAccount(params: {
  email: string
  businessName: string
  obrtknikId: string
}): Promise<{ accountId: string | null; error?: string }> {
  try {
    const account = await getStripe().accounts.create({
      type: 'express',
      country: 'SI',
      email: params.email,
      business_profile: {
        name: params.businessName,
        mcc: '7299', // Business/Professional Services
      },
    })

    // stripe_account_id is a server-only column
    const { error: saveError } = await supabaseAdmin
      .from('obrtnik_profiles')
      .update({ stripe_account_id: account.id } as any)
      .eq('id', params.obrtknikId)

    if (saveError) throw new Error(saveError.message)

    return { accountId: account.id }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    console.error('[payments] createObrtnikStripeAccount error:', errorMessage)
    return { accountId: null, error: errorMessage }
  }
}

/**
 * Create onboarding link for obrtnik to complete Stripe setup
 */
export async function createOnboardingLink(
  stripeAccountId: string
): Promise<{ url: string | null; error?: string }> {
  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

    const accountLink = await getStripe().accountLinks.create({
      account: stripeAccountId,
      refresh_url: `${appUrl}/obrtnik/profil`,
      return_url: `${appUrl}/obrtnik/profil?stripe=connected`,
      type: 'account_onboarding',
    })

    return { url: accountLink.url }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    console.error('[payments] createOnboardingLink error:', errorMessage)
    return { url: null, error: errorMessage }
  }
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
  createObrtnikStripeAccount,
  createOnboardingLink,
  getPaymentStatus,
  getAccountBalance,
}
