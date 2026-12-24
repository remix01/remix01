/** Paid checkout without a signed-in user must still upgrade the right profile. */
const mockUpdate = jest.fn().mockResolvedValue(undefined)
const mockMaybeSingle = jest.fn()
const mockEq = jest.fn()
const mockIs = jest.fn()

jest.mock('@/lib/stripe', () => ({
  stripe: {
    subscriptions: {
      retrieve: jest.fn().mockResolvedValue({ items: { data: [{ price: { id: 'price_pro' } }] } }),
    },
  },
}))
jest.mock('@/lib/services/subscription.service', () => ({
  subscriptionService: { tierFromPriceId: () => 'pro', updateSubscription: mockUpdate },
}))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/lib/supabase-admin', () => {
  const chain: any = {
    select: () => chain,
    eq: (...args: unknown[]) => { mockEq(...args); return chain },
    is: (...args: unknown[]) => { mockIs(...args); return chain },
    maybeSingle: () => mockMaybeSingle(),
  }
  return { supabaseAdmin: { from: () => chain } }
})

import { handleCheckoutCompleted } from '@/lib/stripe/handlers/checkoutCompleted'

const event = (over: object) => ({
  data: { object: { mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', customer_email: 'Ana@Example.com', client_reference_id: null, ...over } },
}) as any

describe('handleCheckoutCompleted', () => {
  beforeEach(() => jest.clearAllMocks())

  it('uses the signed-in user when Stripe has one', async () => {
    await handleCheckoutCompleted(event({ client_reference_id: 'user-1' }))
    expect(mockUpdate).toHaveBeenCalledWith('user-1', 'cus_1', 'pro', 'sub_1')
    expect(mockIs).not.toHaveBeenCalled()
  })

  it('falls back to an unclaimed profile with the same email', async () => {
    mockMaybeSingle.mockResolvedValue({ data: { id: 'user-2' } })
    await handleCheckoutCompleted(event({}))
    expect(mockEq).toHaveBeenCalledWith('email', 'ana@example.com')
    expect(mockIs).toHaveBeenCalledWith('stripe_customer_id', null)
    expect(mockUpdate).toHaveBeenCalledWith('user-2', 'cus_1', 'pro', 'sub_1')
  })
})
