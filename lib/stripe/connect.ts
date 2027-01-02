import type Stripe from 'stripe'

/** Money of LiftGO can reach the bank of the craftsman: Stripe accepts transfers to the account and payouts from it. */
export const isPayoutReady = (account: Stripe.Account) =>
  account.details_submitted === true && account.payouts_enabled === true && account.capabilities?.transfers === 'active'

/**
 * New registrations of craftsmen at Stripe. Off unless STRIPE_CONNECT_ONBOARDING_ENABLED=true.
 * Accounts that exist keep their state, webhooks and payouts. Separate from the switches for
 * payments in lib/payments/liveGuard.ts.
 */
export const isConnectOnboardingEnabled = () => process.env.STRIPE_CONNECT_ONBOARDING_ENABLED === 'true'

export const ONBOARDING_DISABLED = {
  error: 'Registracija pri Stripu trenutno ni na voljo.',
  code: 'CONNECT_ONBOARDING_DISABLED',
}
