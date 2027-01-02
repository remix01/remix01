/**
 * The world of the security tests: two customers, two craftsmen and three admins, with synthetic data.
 * The real routes, guards and settlement code run against an in-memory database and a fake Stripe.
 * Nothing here can reach a real service. Import this file before the code under test.
 */
import { fakeSupabase } from '../helpers/fakeSupabase'

export const ESCROW = '11111111-1111-4111-8111-111111111111'
export const OTHER_ESCROW = '22222222-2222-4222-8222-222222222222'
export const MISSING = '99999999-9999-4999-8999-999999999999'

export type Person = { id: string; email: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> }
const person = (id: string, extra = {}): Person => ({ id, email: `${id}@example.test`, ...extra })
export const people = {
  ana: person('ana'), bor: person('bor'), mojster1: person('mojster1'), mojster2: person('mojster2'),
  podpora: person('podpora'), finance: person('finance'),
}

export const world: { db: ReturnType<typeof fakeSupabase>; user: Person | null } = { db: fakeSupabase({}), user: null }

const calls = () => ({
  paymentIntents: { retrieve: jest.fn(), capture: jest.fn(), cancel: jest.fn() },
  transfers: { list: jest.fn(), create: jest.fn() },
  refunds: { list: jest.fn(), create: jest.fn() },
  accounts: { retrieve: jest.fn() },
  charges: { retrieve: jest.fn() },
})
export const stripe = calls()
/** Everything that moves money */
export const moneyMoves = () => [stripe.paymentIntents.capture, stripe.paymentIntents.cancel, stripe.transfers.create, stripe.refunds.create]
  .reduce((n, fn) => n + fn.mock.calls.length, 0)

const admin = {
  from: (t: string) => world.db.client.from(t),
  auth: { admin: { getUserById: async (id: string) => ({ data: { user: Object.values(people).find((p) => p.id === id) ?? null } }) } },
}
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: admin }))
jest.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => admin,
  createClient: async () => ({ from: admin.from, auth: { getUser: async () => ({ data: { user: world.user }, error: null }) } }),
}))
jest.mock('@/lib/stripe/client', () => ({ stripe }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: jest.fn() } }))
jest.mock('@/lib/rateLimit', () => ({ checkRateLimit: async () => ({ allowed: true }) }))
jest.mock('@/lib/agent/guardrails/rateGuard', () => ({ rateGuard: jest.fn(async () => {}) }))
jest.mock('@/lib/observability', () => ({ agentLogger: new Proxy({}, { get: () => () => () => {} }) }))
jest.mock('@/lib/observability/alerting', () => ({ anomalyDetector: { record: jest.fn() } }))
jest.mock('@/lib/observability/tracing', () => ({
  tracer: { startTrace: () => ({ attributes: {} }), endSpan: () => {}, export: async () => {} },
}))
// Shipped as an ES module only, which Jest does not read
jest.mock('uuid', () => ({ v4: () => require('crypto').randomUUID() }))

export const escrowRow = (id: string, customer: string, partner: string, over = {}) => ({
  id, status: 'paid', lock_version: 0, stripe_payment_intent_id: `pi_${customer}`, user_id: customer, partner_id: partner,
  customer_email: `${customer}@example.test`, inquiry_id: `req-${customer}`, amount_total_cents: 10000, commission_cents: 1000,
  payout_cents: 9000, commission_rate: 0.1, stripe_release_status: null, stripe_capture_status: null, ...over,
})

export function resetWorld(over = {}) {
  jest.clearAllMocks()
  for (const m of ['log', 'info', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => {})
  world.user = null
  world.db = fakeSupabase({
    profiles: [
      { id: 'ana', role: 'narocnik' }, { id: 'bor', role: 'narocnik' },
      { id: 'mojster1', role: 'obrtnik' }, { id: 'mojster2', role: 'obrtnik' },
      { id: 'cudna-vloga', role: 'system' },
    ],
    admin_users: [
      { id: 'a1', auth_user_id: 'podpora', vloga: 'SUPPORT', aktiven: true },
      { id: 'a2', auth_user_id: 'finance', vloga: 'FINANCE', aktiven: true },
      { id: 'a3', auth_user_id: 'bor', vloga: 'SUPER_ADMIN', aktiven: false }, // no longer an admin
    ],
    escrow_transactions: [escrowRow(ESCROW, 'ana', 'mojster1', over), escrowRow(OTHER_ESCROW, 'bor', 'mojster2')],
    obrtnik_profiles: [{ id: 'mojster1', stripe_account_id: 'acct_1' }, { id: 'mojster2', stripe_account_id: 'acct_2' }],
    escrow_audit_log: [], commission_logs: [], escrow_disputes: [],
  })
  stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => ({ id, status: 'succeeded', latest_charge: 'ch_1', transfer_group: 'g', amount: 10000, amount_received: 10000 }))
  stripe.paymentIntents.capture.mockImplementation(async (id: string) => ({ id, status: 'succeeded', latest_charge: 'ch_1', transfer_group: 'g' }))
  stripe.accounts.retrieve.mockResolvedValue({ id: 'acct_1', payouts_enabled: true })
  stripe.transfers.list.mockResolvedValue({ data: [] })
  stripe.transfers.create.mockResolvedValue({ id: 'tr_1' })
  stripe.refunds.list.mockResolvedValue({ data: [] })
  stripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'succeeded', amount: 10000 })
}

export const escrowOf = (id = ESCROW) => world.db.tables.escrow_transactions.find((row) => row.id === id)!

/** Sends a request as this person; the body and the headers are whatever an attacker likes. */
export async function as(user: Person | null, route: any, body: unknown, headers: Record<string, string> = {}) {
  const { NextRequest } = require('next/server')
  world.user = user
  const res: Response = await route(new NextRequest('http://localhost/x', { method: 'POST', headers, body: JSON.stringify(body) }), { params: Promise.resolve({}) })
  return { status: res.status, body: await res.json() }
}
