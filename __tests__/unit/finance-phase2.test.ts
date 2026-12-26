import { fakeSupabase } from '../helpers/fakeSupabase'
import { earningsService } from '@/lib/craftsman/earnings/service'
import { paymentService } from '@/lib/services/paymentService'
import { RateLimiter } from '@/lib/rate-limit/rate-limiter'
import { readFileSync } from 'node:fs'

let mockDb: ReturnType<typeof fakeSupabase>
const mockStripe = {
  accounts: { retrieve: jest.fn() },
  paymentIntents: { create: jest.fn(), retrieve: jest.fn(), cancel: jest.fn() },
}
jest.mock('@/lib/stripe/client', () => ({ stripe: new Proxy({}, { get: (_, k) => (mockStripe as any)[k] }) }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (name: string) => mockDb.client.from(name) } }))
jest.mock('@/lib/notifications', () => ({ sendNotification: async () => {} }))
jest.mock('@/lib/cache/redis-client', () => ({
  ...jest.requireActual('@/lib/cache/redis-client'),
  getRedis: () => null,
}))
const now = new Date().toISOString()
const offer = { id: 'offer', status: 'sprejeta', price_estimate: 250, obrtnik_id: 'p', povprasevanje_id: 'q', povprasevanja: { narocnik_id: 'c' } }
const held = {
  id: 'e', partner_id: 'p', user_id: 'c', ponudba_id: 'offer', status: 'paid',
  amount_total_cents: 25000, commission_cents: 2500, payout_cents: 22500,
  paid_at: now, stripe_payment_intent_id: 'pi_test', stripe_charge_id: 'ch_test', stripe_capture_status: 'captured',
}
const earnings = () => earningsService.getCraftsmanEarnings(mockDb.client as any, 'p')
const intent = (user = 'c') => paymentService.createPaymentIntent(user, 'offer', 'fixture@example.invalid')
const original = process.env
beforeEach(() => {
  process.env = { ...original, STRIPE_SECRET_KEY: 'sk_test_fixture', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture', VERCEL_ENV: 'preview' }
  jest.clearAllMocks()
  mockDb = fakeSupabase({ obrtnik_profiles: [{ id: 'p', stripe_account_id: null }], ponudbe: [offer], escrow_transactions: [], commission_logs: [] }, { escrow_transactions: 'ponudba_id' })
  const from = mockDb.client.from
  mockDb.client.from = table => {
    const q = from(table)
    q.returns = () => q
    q.range = (start: number, end: number) => q.then(({ data }: any) => ({ data: data.slice(start, end + 1), count: data.length, error: null }))
    const then = q.then
    q.then = (ok: Function, bad: Function) => then((result: any) => ok({ ...result, count: result.data?.length }), bad)
    return q
  }
})
afterEach(() => { process.env = original })

it('250 EUR accepted without escrow is not a payment', async () => {
  expect((await earnings()).statistics).toMatchObject({ paidOrdersCount: 0, pendingPayouts: 0, totalEarnings: 0 })
})
it('distinguishes authorisation, held funds, approved pending payout, refund and dispute', async () => {
  for (const [fields, expected] of [
    [{ stripe_charge_id: null, stripe_capture_status: null }, { authorized: 250, paidOrdersCount: 0 }],
    [{}, { held: 250, paidOrdersCount: 1, pendingPayouts: 0 }],
    [{ stripe_release_status: 'release' }, { pendingPayouts: 225 }],
    [{ status: 'disputed' }, { disputed: 250, pendingPayouts: 0 }],
    [{ status: 'refunded', stripe_refund_id: 're_test' }, { refunded: 250, paidOrdersCount: 0 }],
  ]) {
    mockDb.tables.escrow_transactions = [{ ...held, ...fields }]
    expect((await earnings()).statistics).toMatchObject({ ...expected, totalEarnings: 0 })
  }
})
it('totals all transfers in cents, shows ten and isolates the provider', async () => {
  for (let i = 0; i < 12; i++) {
    const id = String(i)
    const partner_id = i === 11 ? 'other' : 'p'
    const stripe_transfer_id = 'tr_' + id
    mockDb.tables.escrow_transactions.push({ ...held, id, partner_id, ponudba_id: id, stripe_payment_intent_id: 'pi_'+id, status: 'released', stripe_transfer_id, released_at: now })
    mockDb.tables.commission_logs.push({ id, partner_id, escrow_id: id, stripe_transfer_id, status: 'transferred', gross_amount_cents: 25000, partner_payout_cents: 22500, commission_cents: 2500 })
  }
  const result = await earnings()
  expect(result.statistics).toMatchObject({ totalEarnings: 2475, thisMonthEarnings: 2475, paidOrdersCount: 11, commission: 275 })
  expect(result.recentPayouts).toHaveLength(10)
  mockDb.tables.commission_logs[0].partner_payout_cents++
  await expect(earnings()).rejects.toThrow()
})
it('verifies Connect instead of hard-coding its state', async () => {
  mockDb.tables.obrtnik_profiles[0].stripe_account_id = 'acct_test'
  mockStripe.accounts.retrieve.mockResolvedValue({ id: 'acct_test', payouts_enabled: true, charges_enabled: true, capabilities: { transfers: 'active' }, details_submitted: true })
  expect((await earnings()).stripeOnboardingComplete).toBe(true)
})
it('fails closed outside test mode', async () => {
  delete process.env.STRIPE_SECRET_KEY
  await expect(intent()).rejects.toMatchObject({ statusCode: 403 })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
})
it.each(['other', 'p', 'admin'])('denies nonowner %s', async user => {
  await expect(intent(user)).rejects.toMatchObject({ statusCode: 404 })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
})
it('concurrent clicks use a single Stripe key and one persisted intent', async () => {
  const keys = new Set()
  const pi = { id: 'pi_test', status: 'requires_payment_method', amount: 25000, currency: 'eur', client_secret: 'fixture', metadata: { ponudba_id: 'offer' }, livemode: false }
  mockStripe.paymentIntents.create.mockImplementation(async (params, options) => {
    expect(params.amount).toBe(25000)
    keys.add(options.idempotencyKey)
    return pi
  })
  mockStripe.paymentIntents.retrieve.mockResolvedValue(pi)
  const results = await Promise.all([intent(), intent()])
  expect(keys.size).toBe(1)
  expect(mockDb.tables.escrow_transactions).toHaveLength(1)
  expect(results[0]).toEqual(results[1])
  expect(mockStripe.paymentIntents.cancel).not.toHaveBeenCalled()
  mockDb.tables.escrow_transactions[0].user_id = 'other'
  await expect(intent()).rejects.toMatchObject({ statusCode: 409 })
})
it('payment limiter refuses an unavailable distributed store', async () => {
  expect((await new RateLimiter(60000, 10, 'payment').check('fixture')).allowed).toBe(false)
})
it('sends only the offer ID, never a client price or legacy job ID', () => {
  const flow = readFileSync('components/payments/PaymentFlow.tsx','utf8')
  expect(flow).toContain('JSON.stringify({ ponudbaId })')
  expect(flow).not.toContain('jobId')
})

it('does not turn a ledger read failure into a zero balance', async () => {
  const from = mockDb.client.from
  mockDb.client.from = table => {
    const query = from(table)
    if (table === 'commission_logs') query.range = async () => ({ error: { code: 'fixture' }, data: null })
    return query
  }
  await expect(earnings()).rejects.toMatchObject({ status: 503 })
})

it('does not cancel a committed intent when only the insert response is lost', async () => {
  const from = mockDb.client.from
  mockDb.client.from = table => {
    const query = from(table)
    if (table !== 'escrow_transactions') return query
    const insert = query.insert
    query.insert = (payload: unknown) => {
      insert(payload)
      const single = query.single
      query.single = async () => {
        await single()
        return { data: null, error: { code: 'timeout' } }
      }
      return query
    }
    return query
  }
  const pi = { id: 'pi_lost', amount: 25000, currency: 'eur', status: 'requires_payment_method', client_secret: 'fixture', livemode: false, metadata: { ponudba_id: 'offer' } }
  mockStripe.paymentIntents.create.mockResolvedValue(pi)
  mockStripe.paymentIntents.retrieve.mockResolvedValue(pi)
  mockStripe.paymentIntents.cancel.mockResolvedValue({})
  await expect(intent()).resolves.toMatchObject({ paymentIntentId: 'pi_lost' })
  expect(mockStripe.paymentIntents.cancel).not.toHaveBeenCalled()
})

it('counts canceled authorizations separately from actual returns', async () => {
  mockDb.tables.escrow_transactions = [{ ...held, status: 'refunded', stripe_charge_id: null, stripe_capture_status: null }]
  expect((await earnings()).statistics).toMatchObject({ refunded: 0, pendingPayouts: 0, paidOrdersCount: 0 })
})

it('checks totals beyond a full PostgREST page even when the display has ten rows', async () => {
  mockDb.tables.escrow_transactions = Array.from({ length: 501 }, (_, i) => ({
    ...held, id: String(i), stripe_payment_intent_id: 'pi_' + i, ponudba_id: String(i), stripe_charge_id: 'ch_' + i,
  }))
  const result = await earnings()
  expect(result.statistics).toMatchObject({ paidOrdersCount: 501, held: 125250, totalEarnings: 0 })
  expect(result.recentPayouts).toEqual([])
})

it('reports transfer-only Connect readiness without requiring card charges',async()=>{
 mockDb.tables.obrtnik_profiles[0].stripe_account_id='acct_test'
 mockStripe.accounts.retrieve.mockResolvedValue({id:'acct_test',payouts_enabled:true,details_submitted:true,charges_enabled:false,capabilities:{transfers:'active'}})
 expect((await earnings()).stripeOnboardingComplete).toBe(true)
})
