/** Explicit QA opt-in. Never infer isolation from the presence of a credential. */
const PRODUCTION_PROJECT = 'whabaeatixtymbccwigu'
const local = new Set(['localhost','127.0.0.1','[::1]','::1'])
function approvedTarget(raw: string | undefined, expectedHost: string | undefined, protocols: string[], label: string) {
  if (process.env.LIFTGO_ISOLATED_TEST_DATABASE !== '1') throw new Error('ISOLATED_TEST_ENV_REQUIRED: set LIFTGO_ISOLATED_TEST_DATABASE only for a disposable synthetic environment')
  let parsed: URL
  try { parsed = new URL(raw ?? '') } catch { throw new Error(`ISOLATED_TEST_ENV_REQUIRED: ${label} is missing or invalid`) }
  if (!protocols.includes(parsed.protocol) || (raw ?? '').includes(PRODUCTION_PROJECT) || ['liftgo.net','www.liftgo.net'].includes(parsed.hostname)) throw new Error(`ISOLATED_TEST_ENV_REQUIRED: ${label} points to a forbidden target`)
  if (!local.has(parsed.hostname) && (!expectedHost || parsed.hostname !== expectedHost)) throw new Error(`ISOLATED_TEST_ENV_REQUIRED: ${label} host has not been approved`)
}
export function requireIsolatedSupabase() {
  approvedTarget(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.LIFTGO_ISOLATED_TEST_SUPABASE_HOST,['http:','https:'],'NEXT_PUBLIC_SUPABASE_URL')
}
export function requireIsolatedDatabase() {
  approvedTarget(process.env.DATABASE_URL,process.env.LIFTGO_ISOLATED_TEST_DATABASE_HOST,['postgres:','postgresql:'],'DATABASE_URL')
}
export function requireIsolatedApp() {
  approvedTarget(process.env.TEST_BASE_URL ?? 'http://localhost:3000',process.env.LIFTGO_ISOLATED_TEST_APP_HOST,['http:','https:'],'TEST_BASE_URL')
}
export function requireStripeTestMode() {
  if (!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY ?? '') || !/^pk_test_/.test(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? '')) throw new Error('STRIPE_TEST_MODE_REQUIRED: only Stripe test keys are allowed')
}

/** Used by the common Jest setup before legacy suites can access a real DB. */
export function validateConfiguredTestTargets() {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (raw && (!local.has(new URL(raw).hostname) || (key && key !== 'development-service-role-key'))) requireIsolatedSupabase()
  if (process.env.DATABASE_URL) requireIsolatedDatabase()
  if (/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? '') || /^pk_live_/.test(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? '')) throw new Error('STRIPE_TEST_MODE_REQUIRED: live keys are forbidden in tests')
}
