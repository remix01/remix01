/** @jest-environment node */
import { NextRequest } from 'next/server'
import { fakeSupabase } from '../helpers/fakeSupabase'

let mockDb: any
let mockUser: { id: string; email: string } | null
const mockPay = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: mockUser } }) } }) }))
jest.mock('@/lib/services/paymentService', () => ({ paymentService: { createPaymentIntent: (...a: unknown[]) => mockPay(...a) } }))
jest.mock('@/lib/services', () => ({ ...jest.requireActual('@/lib/services/serviceError'), ...jest.requireMock('@/lib/services/paymentService') }))
jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))

import { POST as createIntent } from '@/app/api/payments/create-intent/route'
import { POST as createEscrow } from '@/app/api/escrow/create/route'

const alice = { id: 'alice', email: 'a@example.invalid' }
const bob = { id: 'bob', email: 'b@example.invalid' }
const KEY = 'same-key-12345'
const request = (path: string, body: object, key = KEY) => new NextRequest(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body),
})
const intent = (ponudbaId = 'offer-1', key?: string) => createIntent(request('/api/payments/create-intent', { ponudbaId }, key), {} as any)

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockDb = fakeSupabase({ idempotency_keys: [], ponudbe: [{ id: 'offer-1', status: 'sprejeta', price_estimate: 120 }] }, { idempotency_keys: 'key' })
  mockUser = alice
  mockPay.mockReset().mockImplementation(async (userId: string) => ({ escrowId: 'e', clientSecret: `pi_1_secret_${userId}`, amount: 12000, currency: 'eur', commissionCents: 1200, payoutCents: 10800 }))
})
afterEach(() => jest.restoreAllMocks())

describe.each([
  ['create-intent', () => intent()],
  ['escrow/create', () => createEscrow(request('/api/escrow/create', { ponudbaId: 'offer-1' }))],
])('%s', (_name, call) => {
  it("never gives a stored answer to another customer or a visitor", async () => {
    expect((await call()).status).toBe(200)
    mockUser = bob
    expect(JSON.stringify(await (await call()).json())).not.toContain('secret_alice')
    mockUser = null
    const guest = await call()
    expect(guest.status).toBe(401)
    expect(JSON.stringify(await guest.json())).not.toContain('secret_')
  })

  it('does not store the client secret', async () => {
    await call()
    expect(JSON.stringify(mockDb.tables)).not.toContain('_secret_')
  })
})

it('a key belongs to one offer', async () => {
  expect((await intent('offer-1')).status).toBe(200)
  expect((await intent('offer-2')).status).toBe(422)
  expect(mockPay).toHaveBeenCalledTimes(1)
})

it('a repeat asks the payment service again, which knows the open payment', async () => {
  expect((await intent()).status).toBe(200)
  expect((await (await intent()).json()).clientSecret).toBe('pi_1_secret_alice')
  expect(mockPay).toHaveBeenCalledTimes(2)
})

it('a visitor leaves nothing behind', async () => {
  mockUser = null
  await intent()
  expect(mockDb.tables.idempotency_keys).toHaveLength(0)
})

it('no answer without the record of keys', async () => {
  mockDb.client.from = () => ({ insert: async () => ({ error: { code: 'XX000', message: 'down' } }) })
  expect((await intent()).status).toBe(503)
  expect(mockPay).not.toHaveBeenCalled()
})
