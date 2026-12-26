/** The offer checkout and Connect onboarding are not approved for live use. */
export function stripeTestMode() {
  return process.env.VERCEL_ENV !== 'production' &&
    process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') === true &&
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.startsWith('pk_test_') === true
}
