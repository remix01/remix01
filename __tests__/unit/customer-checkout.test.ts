/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

let mockDb: any
const mockStripe = {
  paymentIntents: { create: jest.fn(), retrieve: jest.fn() },
  accounts: { retrieve: jest.fn() },
}
jest.mock('@/lib/env', () => ({ env: { STRIPE_SECRET_KEY: 'sk_test_x' }, isProduction: () => false }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ get stripe() { return mockStripe } }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: jest.fn() } }))

import { GET as stripeReturn } from '@/app/api/payments/return/[id]/route'
import { withoutPaymentSecrets } from '@/lib/observability/payment-secrets'
import { isCustomerCheckoutEnabled } from '@/lib/payments/liveGuard'
import { paymentService } from '@/lib/services/paymentService'

const ready = { details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } }
let intents: Record<string, any>
const pay = (user = 'customer', offer = 'offer', expected?: number) => paymentService.createPaymentIntent(user, offer, 'c@example.invalid', expected)
const view = () => paymentService.getCheckout('customer', 'offer')
const escrows = () => mockDb.tables.escrow_transactions

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  intents = {}
  const byKey: Record<string, any> = {}
  mockStripe.paymentIntents.create.mockReset().mockImplementation(async (params: any, { idempotencyKey }: any) => {
    if (!byKey[idempotencyKey]) {
      const id = `pi_${Object.keys(intents).length + 1}`
      byKey[idempotencyKey] = intents[id] = { ...params, id, client_secret: `${id}_secret_x`, status: 'requires_payment_method' }
    }
    return { ...byKey[idempotencyKey] }
  })
  mockStripe.paymentIntents.retrieve.mockReset().mockImplementation(async (id: string) => ({ ...intents[id] }))
  mockStripe.accounts.retrieve.mockReset().mockResolvedValue(ready)
  mockDb = fakeSupabase({
    profiles: [{ id: 'customer', role: 'narocnik' }, { id: 'craftsman', role: 'obrtnik' }],
    ponudbe: [{
      id: 'offer', status: 'sprejeta', price_estimate: 120.5, price_type: 'fiksna', obrtnik_id: 'craftsman', povprasevanje_id: 'inquiry',
      povprasevanja: { narocnik_id: 'customer', title: 'Pipa', status: 'v_teku' },
    }],
    obrtnik_profiles: [{ id: 'craftsman', business_name: 'Mojster', subscription_tier: 'start', stripe_account_id: 'acct_1' }],
    escrow_transactions: [], escrow_audit_log: [],
  }, { escrow_transactions: 'stripe_payment_intent_id' })
})
afterEach(() => jest.restoreAllMocks())

it('amount, currency, craftsman and commission come from the accepted offer', async () => {
  await expect(pay()).resolves.toMatchObject({ amount: 12050, currency: 'eur' })
  expect(intents.pi_1).toMatchObject({ amount: 12050, currency: 'eur', capture_method: 'manual', payment_method_types: ['card'], metadata: { ponudba_id: 'offer' } })
  const [row] = escrows()
  expect(row).toMatchObject({ status: 'pending', partner_id: 'craftsman', user_id: 'customer', amount_total_cents: 12050 })
  expect(row.commission_cents + row.payout_cents).toBe(12050)
})

it.each([
  ['another customer', 'other', 'offer', 404], ['the craftsman', 'craftsman', 'offer', 404], ['an unknown offer', 'customer', 'nope', 404],
])('refuses %s', async (_n, user, offer, statusCode) => {
  await expect(pay(user, offer)).rejects.toMatchObject({ statusCode })
  await expect(paymentService.getCheckout(user, offer)).rejects.toMatchObject({ statusCode })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
})

it.each([
  ['offer not accepted', () => { mockDb.tables.ponudbe[0].status = 'poslana' }, 400],
  ['customer with the role of a craftsman', () => { mockDb.tables.profiles[0].role = 'obrtnik' }, 403],
  ['craftsman who owns the inquiry', () => { mockDb.tables.ponudbe[0].obrtnik_id = 'customer' }, 404],
  ['cancelled inquiry', () => { mockDb.tables.ponudbe[0].povprasevanja.status = 'preklicano' }, 400],
  ['no price', () => { mockDb.tables.ponudbe[0].price_estimate = null }, 400],
])('refuses: %s', async (_n, change, statusCode) => {
  change()
  await expect(pay()).rejects.toMatchObject({ statusCode })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
})

it('refuses when the customer saw another price', async () => {
  await expect(pay('customer', 'offer', 1)).rejects.toMatchObject({ statusCode: 409 })
  await expect(pay('customer', 'offer', 12050)).resolves.toBeTruthy()
})

it('three clicks at once and a reload are one payment', async () => {
  const all = [...await Promise.all([pay(), pay(), pay()]), await pay()]
  expect(new Set(all.map((p) => p.paymentIntentId))).toEqual(new Set(['pi_1']))
  expect(escrows()).toHaveLength(1)
  expect(Object.keys(intents)).toHaveLength(1)
})

describe('craftsman who cannot be paid', () => {
  it.each([
    ['no account', () => { mockDb.tables.obrtnik_profiles[0].stripe_account_id = null }],
    ['unfinished', () => mockStripe.accounts.retrieve.mockResolvedValue({ ...ready, details_submitted: false })],
    ['no payouts', () => mockStripe.accounts.retrieve.mockResolvedValue({ ...ready, payouts_enabled: false })],
    ['no transfers', () => mockStripe.accounts.retrieve.mockResolvedValue({ ...ready, capabilities: { transfers: 'inactive' } })],
    ['closed', () => mockStripe.accounts.retrieve.mockRejectedValue({ type: 'StripePermissionError' })],
  ])('%s: no payment, clear message', async (_n, change) => {
    change()
    await expect(pay()).rejects.toMatchObject({ code: 'CRAFTSMAN_NOT_READY', statusCode: 409 })
    await expect(view()).resolves.toMatchObject({ state: 'blocked', reason: expect.stringContaining('Mojster še nima') })
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
  })

  it('also stops a payment that was opened before', async () => {
    await pay()
    mockStripe.accounts.retrieve.mockResolvedValue({ ...ready, payouts_enabled: false })
    await expect(pay()).rejects.toMatchObject({ code: 'CRAFTSMAN_NOT_READY' })
  })
})

describe('state after the return', () => {
  it('nothing opened, opened, authorised without a webhook', async () => {
    await expect(view()).resolves.toMatchObject({ state: 'open', expired: false, amountCents: 12050 })
    await pay()
    await expect(view()).resolves.toMatchObject({ state: 'started' })
    intents.pi_1.status = 'requires_capture'
    const authorised = await view()
    expect(authorised.state).toBe('authorised')
    expect(JSON.stringify(authorised)).not.toContain('secret')
    expect(escrows()[0].status).toBe('paid')
    await expect(pay()).rejects.toMatchObject({ statusCode: 409 })
  })

  it.each(['pending', 'paid'])('expired authorisation of a %s escrow: correct state and a new PaymentIntent', async (status) => {
    await pay()
    escrows()[0].status = status
    intents.pi_1.status = 'canceled'
    await expect(view()).resolves.toMatchObject({ state: 'open', expired: true })
    expect(escrows()[0].status).toBe('cancelled')
    await expect(pay()).resolves.toMatchObject({ paymentIntentId: 'pi_2' })
    expect(escrows().map((e: any) => e.status)).toEqual(['cancelled', 'pending'])
  })

  it('a payment of another offer is never handed out', async () => {
    await pay()
    intents.pi_1.metadata = { ponudba_id: 'foreign' }
    await expect(pay()).rejects.toMatchObject({ statusCode: 409 })
  })
})

it('time-out of Stripe: nothing recorded, nothing secret logged, the retry is one payment', async () => {
  const create = mockStripe.paymentIntents.create.getMockImplementation()!
  mockStripe.paymentIntents.create.mockImplementationOnce(async (...args: any[]) => {
    await create(...args) // Stripe did it, the answer was lost
    throw Object.assign(new Error('lost'), { type: 'StripeConnectionError', raw: { payment_intent: { client_secret: 'pi_1_secret_x' } } })
  })
  await expect(pay()).rejects.toMatchObject({ statusCode: 503 })
  expect(JSON.stringify((console.error as jest.Mock).mock.calls)).not.toContain('_secret_')
  await expect(pay()).resolves.toMatchObject({ paymentIntentId: 'pi_1' })
  expect(Object.keys(intents)).toHaveLength(1)
})

it('escrow not saved: the next attempt records the same PaymentIntent', async () => {
  const from = mockDb.client.from
  mockDb.client.from = (t: string) => {
    const q = from(t)
    if (t === 'escrow_transactions') q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: 'XX000', message: 'down' } }) }) })
    return q
  }
  await expect(pay()).rejects.toMatchObject({ statusCode: 500 })
  mockDb.client.from = from
  await expect(pay()).resolves.toMatchObject({ paymentIntentId: 'pi_1' })
  expect(escrows()).toHaveLength(1)
})

describe('page and return address', () => {
  const previous = process.env.CUSTOMER_CHECKOUT_ENABLED
  afterEach(() => { if (previous === undefined) delete process.env.CUSTOMER_CHECKOUT_ENABLED; else process.env.CUSTOMER_CHECKOUT_ENABLED = previous })
  it.each([[undefined, false], ['false', false], ['1', false], ['true', true]])('flag %s: %s', (flag, enabled) => {
    if (flag === undefined) delete process.env.CUSTOMER_CHECKOUT_ENABLED
    else process.env.CUSTOMER_CHECKOUT_ENABLED = flag
    expect(isCustomerCheckoutEnabled()).toBe(enabled)
  })

  it('drops the client secret of Stripe and never leaves the site', async () => {
    const go = async (id: string) => (await stripeReturn({} as any, { params: Promise.resolve({ id }) })).headers.get('location')
    await expect(go('11111111-2222-4333-8444-555555555555')).resolves.toBe('/povprasevanja/11111111-2222-4333-8444-555555555555/placilo')
    await expect(go('//evil.example')).resolves.toBe('/povprasevanja')
  })

  it('Sentry does not receive client secrets', () => {
    const event: any = { request: { query_string: 'payment_intent_client_secret=pi_3Ab_secret_Zz9&x=1' }, breadcrumbs: [{ data: { url: '/a?s=pi_3Ab_secret_Zz9' } }] }
    event.self = event
    const text = JSON.stringify([withoutPaymentSecrets(event).request, event.breadcrumbs])
    expect(text).not.toContain('Zz9')
    expect(text).toContain('pi_3Ab_secret_[removed]')
  })
})
