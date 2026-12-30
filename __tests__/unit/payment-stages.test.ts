/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

let mockDb: any
const mockPayouts = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: { payouts: { list: (...a: unknown[]) => mockPayouts(...a) } } }))
jest.mock('@/lib/admin-auth', () => ({ requireAdmin: jest.fn(async () => ({})), toAdminAuthFailure: jest.fn() }))

import { canRelease, isHeld, isReceived, paymentStage } from '@/lib/payments/stage'
import { earningsService } from '@/lib/craftsman/earnings/service'
import { GET as adminPayments } from '@/app/api/admin/payments/route'

describe('paymentStage', () => {
  it.each([
    [null, 'accepted', false],
    [{ status: 'pending' }, 'accepted', false],
    [{ status: 'cancelled' }, 'accepted', false],
    [{ status: 'paid' }, 'authorised', true],
    [{ status: 'paid', stripe_capture_status: 'captured' }, 'held', true],
    [{ status: 'paid', stripe_capture_status: 'captured', stripe_release_status: 'release' }, 'waiting', false],
    [{ status: 'releasing' }, 'processing', false],
    [{ status: 'disputed', stripe_capture_status: 'captured' }, 'disputed', false],
    [{ status: 'released' }, 'transferred', false],
    [{ status: 'refunded' }, 'refunded', false],
    [{ status: 'refunded', stripe_release_status: 'refund_failed' }, 'review', false],
  ])('%j is %s', (escrow, stage, release) => {
    expect(paymentStage(escrow)).toBe(stage)
    expect(canRelease(paymentStage(escrow))).toBe(release)
  })
})

const now = new Date().toISOString()
const escrow = (id: string, status: string, over = {}) => ({
  id, status, partner_id: 'p1', ponudba_id: `offer-${id}`, created_at: now, released_at: null,
  amount_total_cents: 12000, payout_cents: 10800, stripe_capture_status: 'captured', stripe_release_status: null, ...over,
})
let escrowRows: any[]
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockPayouts.mockReset().mockResolvedValue({ data: [{ id: 'po_1', amount: 5000, status: 'in_transit', arrival_date: 1798675200 }] })
  mockDb = fakeSupabase({
    obrtnik_profiles: [{ id: 'p1', business_name: 'Test', stripe_account_id: 'acct_1', stripe_onboarding_complete: true, subscription_tier: 'pro' }],
    ponudbe: [{ id: 'offer-x', obrtnik_id: 'p1', status: 'sprejeta', price_estimate: 999 }],
    escrow_transactions: escrowRows = [
      escrow('held', 'paid'), escrow('card', 'paid', { stripe_capture_status: null }), escrow('new', 'pending', { stripe_capture_status: null }),
      escrow('back', 'refunded'), escrow('sent', 'released', { released_at: now, stripe_transfer_id: 'tr_1' }),
    ],
  }).client
})

it('a payment under review is held and cannot be released by the customer', () => {
  const e = { status: 'paid', stripe_capture_status: 'captured', stripe_release_status: 'review' }
  expect([paymentStage(e), isHeld(e), canRelease(paymentStage(e))]).toEqual(['review', true, false])
})

it('a refund that failed late is still held, but not for the craftsman', async () => {
  const failed = escrow('failed', 'refunded', { stripe_release_status: 'refund_failed' })
  expect([isHeld(failed), isReceived(failed), isHeld(escrow('back', 'refunded'))]).toEqual([true, true, false])
  const before = await earningsService.getCraftsmanEarnings(mockDb, 'p1')
  escrowRows.push(failed)
  expect((await earningsService.getCraftsmanEarnings(mockDb, 'p1')).statistics).toEqual(before.statistics)
})

describe('craftsman earnings', () => {
  it.each(['disputed', 'releasing', 'resolving'])('still counts collected money as held while %s', async (status) => {
    escrowRows[0].status = status
    const { statistics } = await earningsService.getCraftsmanEarnings(mockDb, 'p1')
    expect(statistics).toMatchObject({ pendingPayouts: 108, paidOrdersCount: 2 })
    const { transactions } = await (await adminPayments()).json()
    expect(transactions.find((t: any) => t.id === 'held')).toMatchObject({ held: true, received: true })
  })

  it('counts only money, not accepted offers, and keeps transfer and bank payout apart', async () => {
    const result = await earningsService.getCraftsmanEarnings(mockDb, 'p1')
    expect(result.statistics).toEqual({ thisMonthEarnings: 108, totalEarnings: 108, pendingPayouts: 108, paidOrdersCount: 2 })
    expect(result.recentPayouts).toEqual([expect.objectContaining({ id: 'sent', amount: 108, ponudba_id: 'offer-sent' })])
    expect(result.bankPayouts).toEqual([expect.objectContaining({ id: 'po_1', amount: 50, status: 'in_transit' })])
    expect(mockPayouts.mock.calls[0][1]).toMatchObject({ stripeAccount: 'acct_1' })
    expect(result.stripeOnboardingComplete).toBe(true)
  })

  it('says that bank payouts are unknown when Stripe does not answer', async () => {
    mockPayouts.mockRejectedValue(new Error('down'))
    await expect(earningsService.getCraftsmanEarnings(mockDb, 'p1')).resolves.toMatchObject({ bankPayouts: null })
  })
})

it('admin payments come from the escrow', async () => {
  const body = await (await adminPayments()).json()
  expect(Object.fromEntries(body.transactions.map((t: any) => [t.id, t.payment_status])))
    .toEqual({ held: 'held', card: 'authorised', new: 'accepted', back: 'refunded', sent: 'transferred' })
  expect(body.payouts).toEqual([expect.objectContaining({ id: 'sent', craftsman_name: 'Test', amount: 108, stripe_transfer_id: 'tr_1' })])
})

it('lists a transfer whose escrow is older than the latest 100', async () => {
  escrowRows.unshift(...Array.from({ length: 100 }, (_, i) => escrow(`n${i}`, 'pending')))
  const body = await (await adminPayments()).json()
  expect(body.transactions).toHaveLength(100)
  expect(body.payouts.map((p: any) => p.id)).toEqual(['sent'])
})
