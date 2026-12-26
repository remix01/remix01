/** @jest-environment node */
import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { fakeSupabase } from '../helpers/fakeSupabase'
import { POST as release } from '@/app/api/escrow/release/route'
import { POST as create } from '@/app/api/payments/create-intent/route'
import { POST as webhook } from '@/app/api/webhooks/stripe/route'
import { syncEscrowWithPaymentIntent } from '@/lib/services/escrowSettlement'

const mockSecret = 'fixture-local-signing-only'
let mockUser = 'owner'
let mockDb: ReturnType<typeof fakeSupabase>
const mockSDK = new Stripe('sk_test_fixture', {
  httpClient: Stripe.createFetchHttpClient(async () => { throw new Error('Network forbidden') }),
})
const mockCreate = jest.fn()
const mockTransfer = jest.fn()
const mockIntent = { id: 'pi_test', currency: 'eur', amount: 25000, amount_received: 25000,
  status: 'succeeded', latest_charge: 'ch_test', livemode: false, metadata: { ponudba_id: 'o' } }
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({
  data: { user: mockUser ? { id: mockUser, email: 'user@example.invalid' } : null },
}) } }) }))
jest.mock('@/lib/admin-auth', () => ({ requireAdmin: async (roles: string[]) => {
  if (!roles.includes(mockUser)) throw new Error('Denied')
  return { userId: mockUser }
} }))
jest.mock('@/lib/env', () => ({ isProduction: () => false, assertEnv: () => {}, env: {
  STRIPE_WEBHOOK_SECRET: 'fixture-local-signing-only', STRIPE_CONNECT_WEBHOOK_SECRET: '', STRIPE_WEBHOOK_SECRETS: '',
} }))
jest.mock('@/lib/stripe/client', () => ({ stripe: {
  webhooks: { constructEvent: (...args: any[]) => (mockSDK.webhooks.constructEvent as any)(...args) },
  accounts: { retrieve: async () => ({ id: 'acct_p', payouts_enabled: true, charges_enabled: true, capabilities: { transfers: 'active' }, details_submitted: true }) },
  paymentIntents: { retrieve: async () => mockIntent, create: (...args: any[]) => mockCreate(...args) },
  charges: { retrieve: async () => ({ id: 'ch_test', payment_intent: 'pi_test', captured: true, amount_captured: 25000,
    currency: 'eur', amount_refunded: 0, livemode: false }) },
  transfers: { list: async () => ({ data: [] }), create: (...args: any[]) => mockTransfer(...args) },
} }))
jest.mock('@/lib/notifications', () => ({ sendNotification: async () => {} }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: async () => {} }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: () => {} } }))
jest.mock('@/lib/rate-limit/limiters', () => ({ paymentLimiter: { check: async () => ({ allowed: true, remaining: 1, limit: 2, resetAt: 0 }) } }))
jest.mock('@/lib/stripe/handlers', () => ({ stripeWebhookHandlers: {
  'payment_intent.succeeded': (event: any) => syncEscrowWithPaymentIntent(event.data.object, event.type),
} }))
const original = process.env
beforeEach(() => {
  process.env = { ...original, STRIPE_SECRET_KEY: 'sk_test_fixture', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture', VERCEL_ENV: 'preview' }
  mockUser = 'owner'
  jest.clearAllMocks()
  mockTransfer.mockResolvedValue({ id: 'tr_test' })
  mockCreate.mockResolvedValue({ ...mockIntent, status: 'requires_payment_method', client_secret: 'fixture' })
  mockDb = fakeSupabase({
    escrow_transactions: [{ id: 'esc', status: 'paid', user_id: 'owner', partner_id: 'p', lock_version: 0, ponudba_id: 'o',
      inquiry_id: 'q', stripe_payment_intent_id: 'pi_test', amount_total_cents: 25000, payout_cents: 22500, commission_cents: 2500 }],
    obrtnik_profiles: [{ id: 'p', stripe_account_id: 'acct_p' }],
    ponudbe: [{ id: 'o', status: 'sprejeta', price_estimate: 250, obrtnik_id: 'p', povprasevanje_id: 'q', povprasevanja: { narocnik_id: 'owner' } }],
    escrow_audit_log: [], commission_logs: [], event_processing_log: [],
  }, { event_processing_log: 'idempotency_key' })
})
afterEach(() => { process.env = original })

const req = (body: object) => new NextRequest('http://localhost/api/escrow/release', { method: 'POST', body: JSON.stringify(body) })
it.each([['owner',200],['other',404],['p',403],['support',404],['finance',200],['super_admin',200],['',401]] as const)(
  'release authorization for %s', async (user, status) => {
    mockUser = user
    expect((await release(req({ escrowId: 'esc' }))).status).toBe(status)
    expect(mockTransfer).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    if (status === 200) expect(mockDb.tables.escrow_audit_log[0]).toMatchObject({ action: 'release_approved', performed_by: user })
  })
it('requires the accepted offer, ignores submitted price and returns server cents', async () => {
  mockDb.tables.escrow_transactions = []
  expect((await create(req({ jobId: 'q', amount: 1 }))).status).toBe(400)
  const response = await create(req({ ponudbaId: 'o', amount: 1 }))
  expect(await response.json()).toMatchObject({ amount: 25000, commissionCents: 2500, payoutCents: 22500 })
  expect(mockCreate.mock.calls[0][0].amount).toBe(25000)
})
it('never enables a production payment or release', async () => {
  process.env.VERCEL_ENV = 'production'
  expect((await release(req({ escrowId: 'esc' }))).status).toBe(403)
  expect((await create(req({ ponudbaId: 'o' }))).status).toBe(403)
  expect(mockTransfer).not.toHaveBeenCalled()
  expect(mockCreate).not.toHaveBeenCalled()
})
it('validates Stripe SDK signatures on raw bytes and deduplicates replay', async () => {
  const payload = JSON.stringify({ id: 'evt_fixture', type: 'payment_intent.succeeded', livemode: false, data: { object: mockIntent } })
  const signature = mockSDK.webhooks.generateTestHeaderString({ payload, secret: mockSecret })
  const send = (body: string) => webhook(new NextRequest('http://localhost/api/webhooks/stripe', {
    method: 'POST', headers: { 'stripe-signature': signature }, body,
  }))
  expect((await send(payload + ' ')).status).toBe(400)
  expect(mockDb.tables.event_processing_log).toHaveLength(0)
  expect((await send(payload)).status).toBe(200)
  expect((await send(payload)).status).toBe(200)
  expect(mockDb.tables.escrow_transactions[0]).toMatchObject({ status: 'paid', stripe_capture_status: 'captured' })
  expect(mockDb.tables.event_processing_log).toHaveLength(1)
  expect(mockTransfer).not.toHaveBeenCalled()
})

it('does not trust an unverified payment state without a matching escrow', async () => {
  mockDb.tables.escrow_transactions = []
  expect((await release(req({ ponudbaId: 'o' }))).status).toBe(404)
  expect(mockTransfer).not.toHaveBeenCalled()
})

it.each(['pending', 'disputed', 'releasing', 'released', 'refunded'])('refuses release from %s', async status => {
  mockDb.tables.escrow_transactions[0].status = status
  expect((await release(req({ escrowId: 'esc' }))).status).toBe(400)
  expect(mockTransfer).not.toHaveBeenCalled()
})
