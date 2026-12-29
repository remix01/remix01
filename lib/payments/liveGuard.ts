import { env } from '@/lib/env'

/**
 * New escrow payments with real money are refused until ESCROW_LIVE_PAYMENTS_ENABLED=true.
 * Only a Stripe test key is let through without it. Subscriptions and payments that
 * already exist (release, refund, webhooks, cron) do not ask.
 */
export const canAcceptNewEscrowPayment = () =>
  /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY.trim()) || process.env.ESCROW_LIVE_PAYMENTS_ENABLED === 'true'
