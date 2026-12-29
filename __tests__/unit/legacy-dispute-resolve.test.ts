/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockStripe: any = {}
let mockDb: any

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'admin-1' } } }) } }),
}))
jest.mock('@/lib/stripe', () => ({ stripe: new Proxy({}, { get: (_t, key) => mockStripe[key as string] }) }))
jest.mock('@/lib/email/sender', () => ({ sendEmail: jest.fn(async () => undefined) }))

import { POST } from '@/app/api/admin/disputes/[jobId]/resolve/route'

const setup = (payment = {}, account: string | null = 'acct_1') => {
  // The real query embeds the payment in the job
  const row = { id: 'pay-1', amount: 100, platform_fee: 10, status: 'DISPUTED', stripe_payment_intent_id: 'pi_1', stripe_transfer_id: null, ...payment }
  mockDb = fakeSupabase({
    admin_users: [{ auth_user_id: 'admin-1', aktiven: true }],
    job: [{ id: 'job-1', title: 'Delo', status: 'DISPUTED', customer_id: 'c', craftworker_id: 'w', payment: row }],
    payment: [row],
    user: [{ id: 'c', name: 'C', email: 'c@example.invalid' }, { id: 'w', name: 'W', email: 'w@example.invalid' }],
    craftworker_profile: [{ user_id: 'w', stripe_account_id: account }],
  })
}
const resolve = (resolution: string, splitPct?: number) => POST(
  new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ resolution, splitPct, reason: 'Dovolj dolg razlog' }) }) as any,
  { params: Promise.resolve({ jobId: 'job-1' }) },
)
const state = () => [mockDb.tables.payment[0].status, mockDb.tables.job[0].status]
const transfer = (over = {}) => ({ id: 'tr_1', amount: 9000, amount_reversed: 0, currency: 'eur', destination: 'acct_1', ...over })

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  setup()
  Object.assign(mockStripe, {
    paymentIntents: { retrieve: jest.fn(async () => ({ id: 'pi_1', status: 'succeeded', currency: 'eur', amount_received: 10000, latest_charge: { transfer: null } })) },
    refunds: { list: jest.fn(async () => ({ data: [] })), create: jest.fn(async (p: any) => ({ id: 're_1', status: 'succeeded', amount: p.amount })) },
    transfers: { list: jest.fn(async () => ({ data: [] })), create: jest.fn(async (p: any) => transfer({ amount: p.amount })) },
  })
})

it.each([
  ['release_to_craftworker', undefined, ['RELEASED', 'COMPLETED'], 0, 1],
  ['refund_to_customer', undefined, ['REFUNDED', 'CANCELLED'], 1, 0],
  ['split', 50, ['RELEASED', 'COMPLETED'], 1, 1],
  ['split', 100, ['REFUNDED', 'CANCELLED'], 1, 0],
])('%s %s is saved after Stripe confirmed it', async (resolution, pct, expected, refunds, transfers) => {
  expect((await resolve(resolution, pct)).status).toBe(200)
  expect(state()).toEqual(expected)
  expect(mockStripe.refunds.create).toHaveBeenCalledTimes(refunds)
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(transfers)
})

describe('nothing is marked as settled', () => {
  const untouched = async (response: Response, status = 409) => {
    expect(response.status).toBe(status)
    expect(state()).toEqual(['DISPUTED', 'DISPUTED'])
  }

  it('without a Stripe account', async () => {
    setup({}, null)
    await untouched(await resolve('release_to_craftworker'))
    await untouched(await resolve('split', 50))
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
  })

  it('without a Stripe payment', async () => {
    setup({ stripe_payment_intent_id: null })
    await untouched(await resolve('refund_to_customer'))
    await untouched(await resolve('release_to_craftworker'))
  })

  it.each(['pending', 'requires_action', 'failed'])('when the refund is %s', async (status) => {
    mockStripe.refunds.create.mockResolvedValue({ id: 're_1', status, amount: 10000 })
    await untouched(await resolve('refund_to_customer'))
  })

  it('when Stripe fails', async () => {
    mockStripe.transfers.create.mockRejectedValue(new Error('timeout'))
    await untouched(await resolve('release_to_craftworker'), 500)
  })

  it.each([
    ['partly reversed', { amount_reversed: 1 }], ['another amount', { amount: 1 }],
    ['another account', { destination: 'acct_2' }], ['another currency', { currency: 'usd' }],
  ])('when the earlier transfer is wrong: %s', async (_name, over) => {
    mockStripe.transfers.list.mockResolvedValue({ data: [transfer(over)] })
    await untouched(await resolve('release_to_craftworker'))
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  })

  it('when the other side already has the money', async () => {
    mockStripe.transfers.list.mockResolvedValue({ data: [transfer()] })
    await untouched(await resolve('refund_to_customer'))
    mockStripe.transfers.list.mockResolvedValue({ data: [] })
    mockStripe.refunds.list.mockResolvedValue({ data: [{ id: 're_1', status: 'succeeded', amount: 10000 }] })
    await untouched(await resolve('release_to_craftworker'))
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  })

  it('when the craftsman was paid with the charge', async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded', currency: 'eur', amount_received: 10000, latest_charge: { transfer: 'tr_9' } })
    await untouched(await resolve('release_to_craftworker'))
  })
})

it('finishes after a lost answer without paying again', async () => {
  mockStripe.transfers.list.mockResolvedValue({ data: [transfer()] })
  expect((await resolve('release_to_craftworker')).status).toBe(200)
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  expect(mockDb.tables.payment[0]).toMatchObject({ status: 'RELEASED', stripe_transfer_id: 'tr_1' })
})
