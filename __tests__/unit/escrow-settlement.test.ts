/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockDb: { current: any } = { current: null }
const mockStripe: any = {
  paymentIntents: { retrieve: jest.fn(), capture: jest.fn(), cancel: jest.fn(), create: jest.fn() },
  transfers: { list: jest.fn(), create: jest.fn() },
  refunds: { list: jest.fn(), create: jest.fn() },
  accounts: { retrieve: jest.fn() },
  charges: { retrieve: jest.fn() },
}
const mockEmit = jest.fn()

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.current.client.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: mockStripeProxy() }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: (...a: unknown[]) => mockEmit(...a) } }))

function mockStripeProxy() {
  return new Proxy({}, { get: (_t, key) => mockStripe[key as string] })
}

import {
  backfillCommissions, refundEscrow, releaseEscrow, resumeSettlement, syncEscrowWithPaymentIntent,
} from '@/lib/services/escrowSettlement'
import { commissionService } from '@/lib/services/commissionService'

const ctx = { actor: 'customer' as const, actorId: 'customer-1' }
const row = (over = {}) => ({
  id: 'esc-1', status: 'paid', lock_version: 0, stripe_payment_intent_id: 'pi_1', partner_id: 'partner-1',
  inquiry_id: 'req-1', amount_total_cents: 10000, commission_cents: 1000, payout_cents: 9000, commission_rate: 0.1, ...over,
})
const paidTransfer = {
  id: 'tr_1', amount: 9000, amount_reversed: 0, reversed: false, currency: 'eur', destination: 'acct_1',
  source_transaction: 'ch_1', metadata: { escrow_id: 'esc-1' },
}
const stripeError = (type: string) => Object.assign(new Error(type), { type })
const setup = (escrow = {}, account: string | null = 'acct_1') => {
  mockDb.current = fakeSupabase({
    escrow_transactions: [row(escrow)],
    obrtnik_profiles: [{ id: 'partner-1', stripe_account_id: account }],
    commission_logs: [],
    escrow_audit_log: [],
  })
}
const escrow = () => mockDb.current.tables.escrow_transactions[0]
const commissions = () => mockDb.current.tables.commission_logs

beforeEach(() => {
  jest.resetAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  setup()
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'requires_capture', transfer_group: 'offer-1' })
  mockStripe.paymentIntents.capture.mockResolvedValue({ id: 'pi_1', status: 'succeeded', latest_charge: 'ch_1', transfer_group: 'offer-1' })
  mockStripe.accounts.retrieve.mockResolvedValue({ id: 'acct_1', payouts_enabled: true })
  mockStripe.transfers.list.mockResolvedValue({ data: [] })
  mockStripe.transfers.create.mockResolvedValue({ id: 'tr_1' })
  mockStripe.refunds.list.mockResolvedValue({ data: [] })
  mockStripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'succeeded', amount: 10000 })
  mockStripe.paymentIntents.cancel.mockResolvedValue({ id: 'pi_1', status: 'canceled' })
  const { sendNotification } = require('@/lib/notifications')
  sendNotification.mockResolvedValue(undefined)
})

describe('release', () => {
  it('marks the escrow released only with a real transfer', async () => {
    await expect(releaseEscrow('esc-1', 'paid', ctx)).resolves.toEqual({ escrowId: 'esc-1', status: 'released' })
    expect(mockStripe.transfers.create.mock.calls[0][0]).toMatchObject({ amount: 9000, destination: 'acct_1', source_transaction: 'ch_1' })
    expect(escrow()).toMatchObject({ status: 'released', stripe_transfer_id: 'tr_1', stripe_capture_status: 'captured' })
    expect(commissions()).toEqual([expect.objectContaining({ escrow_id: 'esc-1', status: 'transferred', stripe_transfer_id: 'tr_1' })])
    expect(mockEmit).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['has no Stripe account', null, true],
    ['cannot receive payouts', 'acct_1', false],
  ])('keeps the escrow paid when the craftsman %s', async (_n, account, enabled) => {
    setup({}, account)
    mockStripe.accounts.retrieve.mockResolvedValue({ id: 'acct_1', payouts_enabled: enabled })
    await expect(releaseEscrow('esc-1', 'paid', ctx)).resolves.toMatchObject({ status: 'paid', payoutPending: true })
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
    expect(escrow()).toMatchObject({ status: 'paid', stripe_release_status: 'release' })
    expect(commissions()).toHaveLength(0)
    expect(mockEmit).not.toHaveBeenCalled()
  })

  it('returns to paid when Stripe rejects the transfer', async () => {
    mockStripe.transfers.create.mockRejectedValue(stripeError('StripeInvalidRequestError'))
    await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
    expect(escrow().status).toBe('paid')
    expect(commissions()).toHaveLength(0)
  })

  it('stays claimed after a lost connection and recovery finds the existing transfer', async () => {
    mockStripe.transfers.create.mockRejectedValue(stripeError('StripeConnectionError'))
    await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
    expect(escrow().status).toBe('releasing')

    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded', latest_charge: 'ch_1', transfer_group: 'offer-1' })
    mockStripe.transfers.list.mockResolvedValue({ data: [{ ...paidTransfer, id: 'tr_lost' }] })
    await expect(resumeSettlement('esc-1')).resolves.toMatchObject({ status: 'released' })
    expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
    expect(escrow()).toMatchObject({ status: 'released', stripe_transfer_id: 'tr_lost' })
  })

  it('pays once when two requests arrive together', async () => {
    const results = await Promise.allSettled([releaseEscrow('esc-1', 'paid', ctx), releaseEscrow('esc-1', 'paid', ctx)])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
  })

  it.each(['pending', 'disputed', 'released', 'refunded', 'cancelled'])('refuses a customer release from %s', async (status) => {
    setup({ status })
    await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toMatchObject({ status: 409 })
    expect(mockStripe.paymentIntents.capture).not.toHaveBeenCalled()
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  })
})

describe('refund', () => {
  it('cancels an authorisation that was never captured', async () => {
    await refundEscrow('esc-1', 'paid', ctx)
    expect(mockStripe.paymentIntents.cancel).toHaveBeenCalled()
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
    expect(escrow().status).toBe('refunded')
  })

  it('refunds a captured payment', async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded', amount_received: 10000 })
    await refundEscrow('esc-1', 'paid', ctx)
    expect(escrow()).toMatchObject({ status: 'refunded', stripe_refund_id: 're_1' })
  })

  it('does not mark a failed refund as refunded', async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded', amount_received: 10000 })
    mockStripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'failed' })
    await expect(refundEscrow('esc-1', 'paid', ctx)).rejects.toMatchObject({ status: 402 })
    expect(escrow().status).toBe('paid')
  })

  it('refuses when the craftsman was already paid', async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded', latest_charge: 'ch_1', transfer_group: 'offer-1' })
    mockStripe.transfers.list.mockResolvedValue({ data: [paidTransfer] })
    await expect(refundEscrow('esc-1', 'paid', ctx)).rejects.toMatchObject({ status: 409 })
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
  })
})

describe('sync with Stripe', () => {
  it('marks an authorised payment paid and is repeatable', async () => {
    setup({ status: 'pending' })
    const pi = { id: 'pi_1', status: 'requires_capture' as const }
    await expect(syncEscrowWithPaymentIntent(pi, 'test')).resolves.toEqual({ applied: true })
    await expect(syncEscrowWithPaymentIntent(pi, 'test')).resolves.toMatchObject({ applied: false })
    expect(escrow().status).toBe('paid')
  })

  it('does not take the claim from a running release', async () => {
    setup({ status: 'releasing' })
    await syncEscrowWithPaymentIntent({ id: 'pi_1', status: 'succeeded' }, 'test')
    expect(escrow().status).toBe('releasing')
  })

  it('cancels an escrow whose authorisation expired', async () => {
    await syncEscrowWithPaymentIntent({ id: 'pi_1', status: 'canceled' }, 'test')
    expect(escrow().status).toBe('cancelled')
  })
})

it('adds a missing commission row once', async () => {
  setup({ status: 'released', stripe_transfer_id: 'tr_1' })
  await expect(backfillCommissions()).resolves.toBe(1)
  await expect(backfillCommissions()).resolves.toBe(0)
  expect(commissions()).toHaveLength(1)
})

// Without Redis the cron runs unlocked: the database claim alone must prevent a second payout
it('pays once when two unlocked payout retries overlap', async () => {
  setup({ stripe_release_status: 'release' })
  const results = await Promise.all([commissionService.retryFailedTransfers(), commissionService.retryFailedTransfers()])
  expect(results.map((r) => r.retried)).toEqual([1, 1])
  expect(results[0].succeeded + results[1].succeeded).toBe(1)
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
  expect(escrow().status).toBe('released')
  expect(commissions()).toHaveLength(1)
})
