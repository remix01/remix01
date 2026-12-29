/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockStripe = { paymentIntents: { create: jest.fn(), retrieve: jest.fn() } }
const mockEnv = { STRIPE_SECRET_KEY: '' }
let mockDb: any
jest.mock('@/lib/env', () => ({ env: mockEnv, isProduction: () => false }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: { get paymentIntents() { return mockStripe.paymentIntents } } }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))

import { paymentService } from '@/lib/services/paymentService'

const pay = () => paymentService.createPaymentIntent('customer-1', 'offer-1', 'c@example.invalid')
const previous = process.env.ESCROW_LIVE_PAYMENTS_ENABLED
afterAll(() => { if (previous === undefined) delete process.env.ESCROW_LIVE_PAYMENTS_ENABLED; else process.env.ESCROW_LIVE_PAYMENTS_ENABLED = previous })

beforeEach(() => {
  delete process.env.ESCROW_LIVE_PAYMENTS_ENABLED
  mockEnv.STRIPE_SECRET_KEY = 'sk_live_x'
  mockStripe.paymentIntents.create.mockReset().mockResolvedValue({ id: 'pi_1', client_secret: 's' })
  mockStripe.paymentIntents.retrieve.mockReset().mockResolvedValue({ id: 'pi_0', client_secret: 's0' })
  mockDb = fakeSupabase({
    ponudbe: [{ id: 'offer-1', status: 'sprejeta', price_estimate: 120, obrtnik_id: 'p', povprasevanje_id: 'i', povprasevanja: { narocnik_id: 'customer-1', title: 'T' } }],
    obrtnik_profiles: [{ id: 'p', subscription_tier: 'start' }],
    escrow_transactions: [],
  })
})

it.each([
  ['sk_live_x', undefined], ['rk_live_x', undefined], ['sk_live_x', 'false'], ['sk_live_x', '1'], ['sk_live_x', 'TRUE '], ['unknown', undefined], ['', undefined],
])('key %s, flag %s: a new payment is refused before Stripe is called', async (key, flag) => {
  mockEnv.STRIPE_SECRET_KEY = key
  if (flag) process.env.ESCROW_LIVE_PAYMENTS_ENABLED = flag
  await expect(pay()).rejects.toMatchObject({ code: 'PAYMENTS_DISABLED', statusCode: 503 })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
  expect(mockDb.tables.escrow_transactions).toHaveLength(0)
})

it.each([['sk_live_x', 'true'], ['sk_test_x', undefined], ['rk_test_x', undefined]])('key %s, flag %s: allowed', async (key, flag) => {
  mockEnv.STRIPE_SECRET_KEY = key
  if (flag) process.env.ESCROW_LIVE_PAYMENTS_ENABLED = flag
  await expect(pay()).resolves.toMatchObject({ paymentIntentId: 'pi_1' })
})

it('a payment that already exists can be finished', async () => {
  mockDb.tables.escrow_transactions.push({ id: 'e', ponudba_id: 'offer-1', status: 'pending', stripe_payment_intent_id: 'pi_0' })
  await expect(pay()).resolves.toMatchObject({ paymentIntentId: 'pi_0' })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
})

// The guard protects only as long as nobody creates a payment elsewhere
it('paymentService is the only code that creates a PaymentIntent or a one-time checkout', () => {
  const { execSync } = require('child_process')
  const files = (pattern: string) => execSync(`grep -rlE "${pattern}" app lib --include=*.ts --include=*.tsx || true`).toString().trim().split('\n').sort()
  expect(files('paymentIntents\\.create\\(')).toEqual(['lib/services/paymentService.ts', 'lib/stripe/client.ts'])
  expect(files("mode: 'payment'")).toEqual([''])
})
