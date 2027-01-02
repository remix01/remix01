import { env } from '@/lib/env'

/**
 * New escrow payments with real money are refused until ESCROW_LIVE_PAYMENTS_ENABLED=true.
 * Only a Stripe test key is let through without it. Subscriptions and payments that
 * already exist (release, refund, webhooks, cron) do not ask.
 */
export const canAcceptNewEscrowPayment = () =>
  /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY.trim()) || process.env.ESCROW_LIVE_PAYMENTS_ENABLED === 'true'

/**
 * The payment page of the customer. Off unless CUSTOMER_CHECKOUT_ENABLED=true, and never
 * without permission for new payments. The page is only the way in: every new payment is
 * still checked by paymentService.
 */
export const isCustomerCheckoutEnabled = () =>
  process.env.CUSTOMER_CHECKOUT_ENABLED === 'true' && canAcceptNewEscrowPayment()
