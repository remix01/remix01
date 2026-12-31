/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

/** What Stripe takes back after the payout, and what an admin sees of it. */
let mockDb: any
const mockRefunds: any[] = []
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (table: string) => mockDb.client.from(table) } }))
jest.mock('@/lib/stripe/client', () => ({
  stripe: {
    paymentIntents: { retrieve: async () => ({ id: 'pi_1', status: 'succeeded', amount_received: 12000, latest_charge: 'ch_1' }) },
    refunds: { list: async () => ({ data: mockRefunds }) },
  },
}))

import { stripeWebhookHandlers } from '@/lib/stripe/handlers'
import { canDispute, isHeld, isReceived, paymentStage } from '@/lib/payments/stage'
import { getEscrowCases } from '@/lib/services/escrowReview'

const escrow = () => mockDb.tables.escrow_transactions[0]
const reversed = (transfer = {}) => stripeWebhookHandlers['transfer.reversed']({
  id: 'evt_1', type: 'transfer.reversed',
  data: { object: { id: 'tr_1', amount: 10800, amount_reversed: 10800, metadata: { payment_intent_id: 'pi_1' }, ...transfer } },
} as any)

beforeEach(() => {
  for (const level of ['error', 'info', 'warn'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  mockRefunds.length = 0
  mockDb = fakeSupabase({
    escrow_transactions: [{
      id: 'esc-1', status: 'released', lock_version: 1, stripe_payment_intent_id: 'pi_1', stripe_transfer_id: 'tr_1',
      stripe_release_status: null, stripe_capture_status: 'captured', customer_email: 'stranka@example.com', partner_id: 'partner-1',
      inquiry_id: 'req-1', amount_total_cents: 12000, payout_cents: 10800, notes: null,
    }],
    escrow_disputes: [], escrow_audit_log: [],
    obrtnik_profiles: [{ id: 'partner-1', business_name: 'Mojster d.o.o.' }],
    povprasevanja: [{ id: 'req-1', title: 'Popravilo strehe' }],
  })
})
afterEach(() => jest.restoreAllMocks())

describe('transfer.reversed', () => {
  it.each([[10800, '108.00'], [500, '5.00']])('%i cents: an admin decides, nothing is marked as refunded', async (amount_reversed, shown) => {
    await reversed({ amount_reversed })
    expect(escrow()).toMatchObject({ status: 'released', stripe_release_status: 'transfer_reversed' })
    expect(escrow().notes).toContain(`${shown} EUR od 108.00 EUR`)
    expect(paymentStage(escrow())).toBe('review')
    // Still money received from the customer, but not known to be with LiftGO
    expect([isReceived(escrow()), isHeld(escrow())]).toEqual([true, false])
    expect(mockDb.tables.escrow_audit_log).toEqual([expect.objectContaining({ action: 'transfer_reversed' })])
  })

  it.each(['paid', 'disputed', 'refunded'])('leaves a payment in %s alone', async (status) => {
    escrow().status = status
    await reversed()
    expect(mockDb.writes).toEqual([])
  })

  it('finds a transfer that was made by hand, without metadata', async () => {
    await reversed({ metadata: {} })
    expect(escrow()).toMatchObject({ status: 'released', stripe_release_status: 'transfer_reversed' })
  })

  it.each([{ payment_intent_id: 'pi_1' }, {}])('ignores another transfer (%j)', async (metadata) => {
    await reversed({ id: 'tr_other', metadata })
    expect(mockDb.writes).toEqual([])
  })

  it.each(['releasing', 'resolving'])('waits for the running settlement (%s)', async (status) => {
    escrow().status = status
    await expect(reversed()).rejects.toThrow('needs Stripe retry')
    expect(mockDb.writes).toEqual([])
  })
})

it.each(['charge.refund.updated', 'refund.updated', 'refund.failed'])('%s: a failed refund opens the payment again', async (type) => {
  Object.assign(escrow(), { status: 'refunded', stripe_transfer_id: null })
  const refund = { id: 're_1', status: 'failed', amount: 12000, payment_intent: 'pi_1', metadata: {} }
  mockRefunds.push(refund)
  const send = () => stripeWebhookHandlers[type]({ id: 'evt_2', type, data: { object: refund } } as any)
  await send()
  expect(escrow()).toMatchObject({ status: 'paid', stripe_release_status: 'review' })
  const writes = mockDb.writes.length
  await send() // Stripe may send the same failure under several names
  expect(escrow()).toMatchObject({ status: 'paid', stripe_release_status: 'review' })
  expect(mockDb.writes.filter((w: any) => w.table === 'escrow_audit_log')).toHaveLength(1)
  expect(writes).toBeGreaterThan(0)
})

it('lets the parties object only while the money is with LiftGO', () => {
  const stage = (status: string, release: string | null = null) =>
    paymentStage({ status, stripe_capture_status: 'captured', stripe_release_status: release })
  expect([stage('paid'), stage('paid', 'release')].map(canDispute)).toEqual([true, true])
  expect([stage('paid', 'review'), stage('released'), stage('refunded'), stage('disputed'), stage('pending'), null].some(canDispute)).toBe(false)
})

describe('cases for the admin', () => {
  it('shows a dispute with its reason', async () => {
    Object.assign(escrow(), { status: 'disputed' })
    mockDb.tables.escrow_disputes.push(
      { escrow_id: 'esc-1', status: 'resolved_narocnik', reason: 'Star spor' },
      { escrow_id: 'esc-1', status: 'open', reason: 'Delo ni dokončano', description: null, opened_by_role: 'narocnik', created_at: '2026-12-01' },
    )
    expect(await getEscrowCases()).toEqual([{
      id: 'esc-1', title: 'Popravilo strehe', customer: 'stranka@example.com', craftsman: 'Mojster d.o.o.', amountCents: 12000,
      payoutCents: 10800, stage: 'disputed', note: null, open: true,
      dispute: { reason: 'Delo ni dokončano', description: null, openedBy: 'narocnik', createdAt: '2026-12-01' },
    }])
  })

  it('shows a reversed transfer, but no decision for it', async () => {
    await reversed()
    expect(await getEscrowCases()).toEqual([expect.objectContaining({ stage: 'review', open: false, note: expect.stringContaining('razveljavljeno') })])
  })

  it('shows a new dispute behind more than 200 old cases', async () => {
    const old = { ...escrow(), stripe_release_status: 'transfer_reversed', created_at: '2026-01-01' }
    mockDb.tables.escrow_transactions = [
      ...Array.from({ length: 400 }, (_, i) => ({ ...old, id: `old-${String(i).padStart(3, '0')}` })),
      { ...old, id: 'new', status: 'disputed', stripe_release_status: null, created_at: '2026-12-01' },
    ]
    const cases = await getEscrowCases()
    expect(new Set(cases.map((c) => c.id)).size).toBe(401)
    expect(cases.at(-1)).toMatchObject({ id: 'new', open: true })
  })
})
