import type Stripe from 'stripe'

/** Money of LiftGO can reach the bank of the craftsman: Stripe accepts transfers to the account and payouts from it. */
export const isPayoutReady = (account: Stripe.Account) =>
  account.details_submitted === true && account.payouts_enabled === true && account.capabilities?.transfers === 'active'
