/** @jest-environment node */
/** What the customer pays and what is saved: the price of the accepted offer and the commission of the plan, from the database only. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
const mockStripe = {
  paymentIntents: { create: jest.fn(), retrieve: jest.fn() },
  accounts: { retrieve: async () => ({ details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } }) },
}
jest.mock('@/lib/env', () => ({ env: { STRIPE_SECRET_KEY: 'sk_test_x' }, isProduction: () => false }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: mockStripe }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))

import { paymentService } from '@/lib/services/paymentService'

const pay = (user = 'ana', expected?: number) => paymentService.createPaymentIntent(user, 'offer', `${user}@example.test`, expected)
const offer = () => mockDb.tables.ponudbe[0]
const saved = () => mockDb.tables.escrow_transactions

beforeEach(() => {
  mockStripe.paymentIntents.create.mockReset().mockResolvedValue({ id: 'pi_1', client_secret: 's' })
  mockDb = fakeSupabase({
    profiles: [{ id: 'ana', role: 'narocnik' }, { id: 'cene', role: 'narocnik' }, { id: 'dan', role: 'obrtnik' }],
    ponudbe: [{ id: 'offer', status: 'sprejeta', price_estimate: 120, obrtnik_id: 'bor', povprasevanje_id: 'request', povprasevanja: { narocnik_id: 'ana', title: 'Kopalnica', status: 'v_teku' } }],
    obrtnik_profiles: [{ id: 'bor', subscription_tier: 'start', stripe_account_id: 'acct_bor' }],
    escrow_transactions: [], escrow_audit_log: [],
  })
})

it.each([
  ['start', 120, 12000, 1200, 10800], ['pro', 120, 12000, 600, 11400], [null, 120, 12000, 1200, 10800],
  ['start', 99.99, 9999, 1000, 8999], ['pro', 99.99, 9999, 500, 9499], ['start', 1, 100, 10, 90], ['start', 1234.56, 123456, 12346, 111110],
])('plan %s, offer of %s EUR', async (plan, price, amount, commission, payout) => {
  mockDb.tables.obrtnik_profiles[0].subscription_tier = plan
  offer().price_estimate = price
  await pay()
  expect(mockStripe.paymentIntents.create.mock.calls[0][0]).toMatchObject({ amount, currency: 'eur', capture_method: 'manual', transfer_group: 'offer' })
  expect(saved()).toHaveLength(1)
  expect(saved()[0]).toMatchObject({ amount_total_cents: amount, commission_cents: commission, payout_cents: payout, user_id: 'ana', partner_id: 'bor', status: 'pending' })
  expect(commission + payout).toBe(amount)
})

it('leaves the first entry of the audit trail', async () => {
  await pay()
  expect(mockDb.tables.escrow_audit_log).toEqual([expect.objectContaining({
    transaction_id: saved()[0].id, action: 'created', old_state: null,
    new_state: expect.objectContaining({ status: 'pending', actor: 'customer', actor_id: 'ana', amount_cents: 12000 }),
  })])
})

it.each([
  ['another customer', () => pay('cene'), 404],
  ['the craftsman of the offer', () => pay('bor'), 404],
  ['a price that the customer did not see', () => pay('ana', 100), 409],
  ['an offer that is not accepted', () => { offer().status = 'poslana'; return pay() }, 400],
  ['an offer without a price', () => { offer().price_estimate = null; return pay() }, 400],
  ['a cancelled request', () => { offer().povprasevanja.status = 'preklicano'; return pay() }, 400],
  ['an offer that is already paid', () => {
    saved().push({ id: 'e0', ponudba_id: 'offer', status: 'paid', stripe_payment_intent_id: 'pi_0', amount_total_cents: 12000 })
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_0', status: 'succeeded', amount: 12000, currency: 'eur', metadata: { ponudba_id: 'offer' } })
    return pay()
  }, 409],
])('refuses %s, and Stripe gets no new payment', async (_name, attempt, statusCode) => {
  await expect(attempt()).rejects.toMatchObject({ statusCode })
  expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled()
})
