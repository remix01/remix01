/** @jest-environment node */
/** The plan decides the commission (START 10 %, PRO 5 %). It follows Stripe, in both tables, and only for the customer of the event. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
let mockFailing: string | null
const mockStripe = { subscriptions: { retrieve: jest.fn() } }
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => {
  const query = mockDb.client.from(t)
  if (t !== mockFailing) return query
  return Object.assign(query, { update: () => ({ eq: async () => ({ error: { message: 'database is down' } }) }) })
} } }))
jest.mock('@/lib/stripe', () => ({ stripe: mockStripe }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }))
jest.mock('@/lib/agents/notifications/smartNotificationAgent', () => ({ sendSubscriptionExpiringNotification: jest.fn(async () => undefined) }))

import { STRIPE_PRODUCTS } from '@/lib/stripe/config'
import { handleCheckoutCompleted } from '@/lib/stripe/handlers/checkoutCompleted'
import { handleSubscriptionUpdated } from '@/lib/stripe/handlers/subscriptionUpdated'

const subscription = (status: string, over = {}) => ({
  id: 'sub_1', customer: 'cus_bor', status, metadata: {}, items: { data: [{ price: { id: STRIPE_PRODUCTS.PRO.priceId } }] }, ...over,
})
const event = (type: string, object: object) => ({ type: `customer.subscription.${type}`, data: { object } }) as any
const checkout = (over = {}) => ({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', customer: 'cus_new', subscription: 'sub_1', client_reference_id: null, ...over } } }) as any
const plans = (id: string) => ['profiles', 'obrtnik_profiles'].map((t) => mockDb.tables[t].find((r) => r.id === id)!.subscription_tier)

beforeEach(() => {
  for (const level of ['error', 'log'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  mockFailing = null
  mockStripe.subscriptions.retrieve.mockReset().mockResolvedValue(subscription('active'))
  const rows = () => [
    { id: 'bor', email: 'bor@example.test', stripe_customer_id: 'cus_bor', subscription_tier: 'start' },
    { id: 'dan', email: 'dan@example.test', stripe_customer_id: 'cus_dan', subscription_tier: 'start' },
    { id: 'eva', email: 'eva@example.test', stripe_customer_id: null, subscription_tier: 'start' },
  ]
  mockDb = fakeSupabase({ profiles: rows(), obrtnik_profiles: rows(), notification_logs: [] })
})

it.each([
  ['active', 'pro'], ['trialing', 'pro'], ['past_due', 'start'], ['unpaid', 'start'], ['canceled', 'start'], ['incomplete', 'start'], ['incomplete_expired', 'start'], ['paused', 'start'],
])('a PRO subscription that is %s gives %s, in both tables and to nobody else', async (status, plan) => {
  for (const t of ['profiles', 'obrtnik_profiles']) mockDb.tables[t][0].subscription_tier = plan === 'pro' ? 'start' : 'pro'
  mockStripe.subscriptions.retrieve.mockResolvedValue(subscription(status))
  await handleSubscriptionUpdated(event('updated', subscription('active')))
  expect(plans('bor')).toEqual([plan, plan])
  expect([plans('dan'), plans('eva')].flat()).toEqual(['start', 'start', 'start', 'start'])
})

it('a late event does not bring back a plan that has ended since', async () => {
  mockStripe.subscriptions.retrieve.mockResolvedValue(subscription('canceled'))
  await handleSubscriptionUpdated(event('created', subscription('active', { metadata: { user_id: 'bor' } })))
  expect(plans('bor')).toEqual(['start', 'start'])
})

it('a deleted subscription ends the plan without asking Stripe', async () => {
  for (const t of ['profiles', 'obrtnik_profiles']) mockDb.tables[t][0].subscription_tier = 'pro'
  await handleSubscriptionUpdated(event('deleted', subscription('canceled')))
  expect(plans('bor')).toEqual(['start', 'start'])
  expect(mockStripe.subscriptions.retrieve).not.toHaveBeenCalled()
})

it('an unknown price gives no paid plan', async () => {
  mockStripe.subscriptions.retrieve.mockResolvedValue(subscription('active', { items: { data: [{ price: { id: 'price_unknown' } }] } }))
  await handleSubscriptionUpdated(event('updated', subscription('active')))
  expect(plans('bor')).toEqual(['start', 'start'])
})

it('an unknown customer changes nobody', async () => {
  mockStripe.subscriptions.retrieve.mockResolvedValue(subscription('active', { customer: 'cus_unknown' }))
  await handleSubscriptionUpdated(event('updated', subscription('active')))
  expect(mockDb.writes).toEqual([])
})

it('a checkout without a session finds the profile by e-mail, but never takes over one that has a Stripe customer', async () => {
  await handleCheckoutCompleted(checkout({ customer_email: 'Dan@example.test' }))
  expect([plans('dan'), mockDb.tables.profiles[1].stripe_customer_id]).toEqual([['start', 'start'], 'cus_dan'])
  await handleCheckoutCompleted(checkout({ customer_email: 'Eva@example.test' }))
  expect([plans('eva'), mockDb.tables.profiles[2].stripe_customer_id]).toEqual([['pro', 'pro'], 'cus_new'])
})

it('a one-time payment gives no plan', async () => {
  await handleCheckoutCompleted(checkout({ mode: 'payment', client_reference_id: 'bor' }))
  expect(mockDb.writes).toEqual([])
})

it.each(['profiles', 'obrtnik_profiles'])('a failed write to %s is an error, so that Stripe sends the event again', async (table) => {
  mockFailing = table
  await expect(handleSubscriptionUpdated(event('updated', subscription('active')))).rejects.toThrow('database is down')
})
