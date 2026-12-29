/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

/**
 * A Stripe that keeps its real rules for transfers (seen in the sandbox): a transfer
 * takes the group of the charge that funds it, another group is refused, and
 * the transfers of one charge cannot exceed it.
 */
const mockStripe: any = {}
let mockDb: any

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: new Proxy({}, { get: (_t, key) => mockStripe[key as string] }) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: jest.fn() } }))

import { refundEscrow, releaseEscrow, resumeSettlement } from '@/lib/services/escrowSettlement'
import { commissionService } from '@/lib/services/commissionService'
import { stripeWebhookHandlers } from '@/lib/stripe/handlers'

const ctx = { actor: 'customer' as const }
const OFFER = 'offer-1'
let transfers: any[]
let loseAnswer: boolean

const escrow = (id: string, over = {}) => ({
  id, status: 'paid', lock_version: 0, stripe_payment_intent_id: `pi_${id}`, partner_id: 'partner-1', ponudba_id: OFFER,
  amount_total_cents: 12000, commission_cents: 1200, payout_cents: 10800, ...over,
})
const complete = (over = {}) => ({
  id: 'tr_x', amount: 10800, amount_reversed: 0, reversed: false, currency: 'eur', destination: 'acct_1',
  source_transaction: 'ch_a', metadata: { escrow_id: 'a' }, transfer_group: OFFER, ...over,
})
const row = (id: string) => mockDb.tables.escrow_transactions.find((r: any) => r.id === id)

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  transfers = []
  loseAnswer = false
  mockDb = fakeSupabase({
    escrow_transactions: [escrow('a'), escrow('b')],
    obrtnik_profiles: [{ id: 'partner-1', stripe_account_id: 'acct_1' }],
  })
  const invalid = (message: string) => Object.assign(new Error(message), { type: 'StripeInvalidRequestError' })
  const pi = (id: string, transfer_group: string | null = OFFER) => ({ id, status: 'succeeded', amount_received: 12000, latest_charge: id.replace('pi', 'ch'), transfer_group })
  Object.assign(mockStripe, {
    paymentIntents: { retrieve: jest.fn(async (id: string) => pi(id)) },
    charges: { retrieve: jest.fn(async () => ({ transfer_group: OFFER })) },
    accounts: { retrieve: async () => ({ id: 'acct_1', payouts_enabled: true }) },
    refunds: { list: jest.fn(async () => ({ data: [] })), create: jest.fn(async () => ({ id: 're_1', status: 'succeeded', amount: 12000 })) },
    transfers: {
      // Newest first, in pages
      list: jest.fn(async ({ transfer_group, limit, starting_after }: any) => {
        const all = transfers.filter((t) => t.transfer_group === transfer_group)
        const start = starting_after ? all.findIndex((t) => t.id === starting_after) + 1 : 0
        return { data: all.slice(start, start + limit), has_more: start + limit < all.length }
      }),
      retrieve: jest.fn(async (id: string) => transfers.find((t) => t.id === id)),
      create: jest.fn(async (p: any, { idempotencyKey }: any) => {
        const repeated = transfers.find((t) => t.key === idempotencyKey)
        if (repeated) return repeated
        if (p.transfer_group) throw invalid('You cannot use `transfer_group` if the `source_transaction` already has one set.')
        const used = transfers.filter((t) => t.source_transaction === p.source_transaction && !t.reversed).reduce((s, t) => s + t.amount, 0)
        if (used + p.amount > 12000) throw invalid('Insufficient funds in source_transaction')
        const transfer = { ...p, key: idempotencyKey, id: `tr_${transfers.length + 1}`, transfer_group: OFFER, amount_reversed: 0, reversed: false }
        transfers.push(transfer)
        if (loseAnswer) throw Object.assign(new Error('timeout'), { type: 'StripeConnectionError' })
        return transfer
      }),
    },
  })
})

it('pays the craftsman of a payment that carries the group of the offer', async () => {
  await expect(releaseEscrow('a', 'paid', ctx)).resolves.toMatchObject({ status: 'released' })
  expect(transfers).toEqual([expect.objectContaining({ amount: 10800, source_transaction: 'ch_a' })])
  expect(row('a')).toMatchObject({ status: 'released', stripe_transfer_id: 'tr_1' })
})

it('finds the transfer whose answer was lost and does not pay again', async () => {
  loseAnswer = true
  await expect(releaseEscrow('a', 'paid', ctx)).rejects.toThrow('timeout')
  expect(row('a').status).toBe('releasing')

  await expect(resumeSettlement('a')).resolves.toMatchObject({ status: 'released' })
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
  expect(row('a').stripe_transfer_id).toBe('tr_1')
})

it('finds a transfer made by hand in Stripe from the same charge', async () => {
  transfers.push(complete({ id: 'tr_hand', source_transaction: { id: 'ch_a' }, metadata: {} }))
  await releaseEscrow('a', 'paid', ctx)
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  expect(row('a').stripe_transfer_id).toBe('tr_hand')
})

it('does not take the transfer of another payment of the same offer for its own', async () => {
  await releaseEscrow('a', 'paid', ctx)
  await releaseEscrow('b', 'paid', ctx)
  expect(transfers.map((t) => t.source_transaction)).toEqual(['ch_a', 'ch_b'])
  expect(row('b').stripe_transfer_id).toBe('tr_2')
})

it('after a complete reversal only an admin can pay again', async () => {
  await releaseEscrow('a', 'paid', ctx)
  Object.assign(transfers[0], { reversed: true, amount_reversed: 10800 })
  Object.assign(row('a'), { status: 'paid', stripe_release_status: 'release' })

  await commissionService.retryFailedTransfers()
  expect(row('a')).toMatchObject({ status: 'paid', stripe_release_status: 'review' })
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)

  await expect(releaseEscrow('a', 'paid', { actor: 'admin' })).resolves.toMatchObject({ status: 'released' })
  expect(row('a').stripe_transfer_id).toBe('tr_2')
})

it('refunds after a complete reversal', async () => {
  transfers.push(complete({ reversed: true, amount_reversed: 10800 }))
  await expect(refundEscrow('a', 'paid', ctx)).resolves.toMatchObject({ status: 'refunded' })
})

it('refuses a refund when the craftsman already has the money', async () => {
  await releaseEscrow('a', 'paid', ctx)
  Object.assign(row('a'), { status: 'paid' }) // e.g. the database was restored
  await expect(refundEscrow('a', 'paid', ctx)).rejects.toMatchObject({ status: 409 })
  expect(mockStripe.refunds.create).not.toHaveBeenCalled()
  await expect(refundEscrow('b', 'paid', ctx)).resolves.toMatchObject({ status: 'refunded' })
})

it('asks the charge when the payment itself has no group', async () => {
  transfers.push(complete({ id: 'tr_old' }))
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_a', status: 'succeeded', latest_charge: 'ch_a', transfer_group: null })
  await releaseEscrow('a', 'paid', ctx)
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

describe('a transfer that is not exactly the payout stops automation', () => {
  const wrong: Array<[string, any[]]> = [
    ['partly reversed', [complete({ amount_reversed: 1 })]],
    ['too low', [complete({ amount: 5000 })]],
    ['too high', [complete({ amount: 10801 })]],
    ['in another currency', [complete({ currency: 'usd' })]],
    ['to another account', [complete({ destination: 'acct_other' })]],
    ['from another charge', [complete({ source_transaction: 'ch_other' })]],
    ['labelled with another escrow', [complete({ metadata: { escrow_id: 'b' } })]],
    ['made by hand without a charge', [complete({ source_transaction: null, metadata: {} })]],
    ['doubled', [complete(), complete({ id: 'tr_y' })]],
  ]

  it.each(wrong)('%s: no payout, no refund, no retry', async (_name, found) => {
    transfers.push(...found)
    Object.assign(row('a'), { stripe_release_status: 'release' })
    await commissionService.retryFailedTransfers()
    expect(row('a')).toMatchObject({ status: 'paid', stripe_release_status: 'review', notes: expect.stringContaining('ročni pregled') })

    await expect(commissionService.retryFailedTransfers()).resolves.toMatchObject({ retried: 0 })
    await expect(releaseEscrow('a', 'paid', ctx)).rejects.toMatchObject({ status: 409 })
    await expect(releaseEscrow('a', 'paid', { actor: 'admin' })).rejects.toMatchObject({ status: 409 })
    await expect(refundEscrow('a', 'paid', { actor: 'admin' })).rejects.toMatchObject({ status: 409 })
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
  })

  it.each(wrong)('%s: the webhook does not close the escrow', async (_name, found) => {
    transfers.push(...found)
    await stripeWebhookHandlers['transfer.created']({
      id: 'evt_1', type: 'transfer.created', data: { object: { ...found[0], metadata: { payment_intent_id: 'pi_a' } } },
    } as any)
    expect(row('a')).toMatchObject({ status: 'paid', stripe_release_status: 'review' })
  })

  it('a dispute decision also waits, and the dispute stays open', async () => {
    transfers.push(complete({ amount_reversed: 1 }))
    Object.assign(row('a'), { status: 'disputed' })
    await expect(releaseEscrow('a', 'disputed', { actor: 'admin' })).rejects.toMatchObject({ status: 409 })
    expect(row('a')).toMatchObject({ status: 'disputed', stripe_release_status: 'review' })
  })
})

it('the webhook closes the escrow for the complete transfer', async () => {
  jest.spyOn(console, 'info').mockImplementation(() => {})
  transfers.push(complete())
  await stripeWebhookHandlers['transfer.created']({
    id: 'evt_1', type: 'transfer.created', data: { object: complete({ metadata: { payment_intent_id: 'pi_a' } }) },
  } as any)
  expect(row('a')).toMatchObject({ status: 'released', stripe_transfer_id: 'tr_x' })
})

it('finds the transfer on a later page', async () => {
  transfers.push(...Array.from({ length: 250 }, (_, i) => complete({ id: `tr_b${i}`, source_transaction: 'ch_b', metadata: { escrow_id: 'b' } })), complete({ id: 'tr_last' }))
  await releaseEscrow('a', 'paid', ctx)
  expect(mockStripe.transfers.list).toHaveBeenCalledTimes(3)
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  expect(row('a').stripe_transfer_id).toBe('tr_last')
})

it('finds the recorded transfer outside the group', async () => {
  transfers.push(complete({ transfer_group: 'other' }))
  Object.assign(row('a'), { stripe_transfer_id: 'tr_x' })
  await releaseEscrow('a', 'paid', ctx)
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  expect(row('a').status).toBe('released')
})

it('recognises the payment when the craftsman can no longer be paid', async () => {
  transfers.push(complete())
  mockStripe.accounts.retrieve = async () => ({ id: 'acct_1', payouts_enabled: false })
  await expect(releaseEscrow('a', 'paid', ctx)).resolves.toMatchObject({ status: 'released' })
})

describe('recovery', () => {
  const interrupted = { status: 'releasing', stripe_release_status: 'release', lock_version: 1, updated_at: '2020-01-01T00:00:00Z' }

  it('repeats an unanswered request with the same key, also when the list does not show the transfer yet', async () => {
    loseAnswer = true
    await expect(releaseEscrow('a', 'paid', ctx)).rejects.toThrow('timeout')
    mockStripe.transfers.list.mockResolvedValueOnce({ data: [], has_more: false })
    await expect(resumeSettlement('a')).resolves.toMatchObject({ status: 'released' })
    const keys = mockStripe.transfers.create.mock.calls.map((c: any) => c[1].idempotencyKey)
    expect(keys).toEqual(['escrow-transfer:a:1', 'escrow-transfer:a:1'])
    expect(transfers).toHaveLength(1)
  })

  it('lets only one of two simultaneous recoveries continue', async () => {
    Object.assign(row('a'), interrupted)
    const results = await Promise.allSettled([resumeSettlement('a'), resumeSettlement('a')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['stays claimed while the first request is running', 'idempotency_key_in_use', { status: 'releasing', stripe_release_status: 'release' }],
    ['asks for a review when the key was used with other terms', undefined, { status: 'paid', stripe_release_status: 'review' }],
  ])('%s', async (_name, code, expected) => {
    Object.assign(row('a'), interrupted)
    mockStripe.transfers.create.mockRejectedValueOnce(Object.assign(new Error('key'), { type: 'StripeIdempotencyError', code }))
    await expect(resumeSettlement('a')).rejects.toThrow('key')
    expect(row('a')).toMatchObject(expected)
  })
})
