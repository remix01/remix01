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

const ctx = { actor: 'customer' as const }
const OFFER = 'offer-1'
let transfers: any[]
let loseAnswer: boolean

const escrow = (id: string, over = {}) => ({
  id, status: 'paid', lock_version: 0, stripe_payment_intent_id: `pi_${id}`, partner_id: 'partner-1', ponudba_id: OFFER,
  amount_total_cents: 12000, commission_cents: 1200, payout_cents: 10800, ...over,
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
  const pi = (id: string, transfer_group: string | null = OFFER) => ({ id, status: 'succeeded', latest_charge: id.replace('pi', 'ch'), transfer_group })
  Object.assign(mockStripe, {
    paymentIntents: { retrieve: jest.fn(async (id: string) => pi(id)) },
    charges: { retrieve: jest.fn(async () => ({ transfer_group: OFFER })) },
    accounts: { retrieve: async () => ({ id: 'acct_1', payouts_enabled: true }) },
    refunds: { create: jest.fn(async () => ({ id: 're_1', status: 'succeeded' })) },
    transfers: {
      list: async ({ transfer_group }: any) => ({ data: transfers.filter((t) => t.transfer_group === transfer_group) }),
      create: jest.fn(async (p: any) => {
        if (p.transfer_group) throw invalid('You cannot use `transfer_group` if the `source_transaction` already has one set.')
        const used = transfers.filter((t) => t.source_transaction === p.source_transaction && !t.reversed).reduce((s, t) => s + t.amount, 0)
        if (used + p.amount > 12000) throw invalid('Insufficient funds in source_transaction')
        const transfer = { ...p, id: `tr_${transfers.length + 1}`, transfer_group: OFFER, reversed: false }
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
  transfers.push({ id: 'tr_hand', amount: 10800, source_transaction: { id: 'ch_a' }, metadata: {}, transfer_group: OFFER, reversed: false })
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

it('pays again only when the earlier transfer was reversed', async () => {
  await releaseEscrow('a', 'paid', ctx)
  transfers[0].reversed = true
  Object.assign(row('a'), { status: 'paid' })
  await releaseEscrow('a', 'paid', ctx)
  expect(row('a').stripe_transfer_id).toBe('tr_2')
})

it('refuses a refund when the craftsman already has the money', async () => {
  await releaseEscrow('a', 'paid', ctx)
  Object.assign(row('a'), { status: 'paid' }) // e.g. the database was restored
  await expect(refundEscrow('a', 'paid', ctx)).rejects.toMatchObject({ status: 409 })
  expect(mockStripe.refunds.create).not.toHaveBeenCalled()
  await expect(refundEscrow('b', 'paid', ctx)).resolves.toMatchObject({ status: 'refunded' })
})

it('asks the charge when the payment itself has no group', async () => {
  transfers.push({ id: 'tr_old', source_transaction: 'ch_a', transfer_group: OFFER, reversed: false })
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_a', status: 'succeeded', latest_charge: 'ch_a', transfer_group: null })
  await releaseEscrow('a', 'paid', ctx)
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})
