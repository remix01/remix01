/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

/** A Stripe whose refunds can wait or fail, and that replays its first answer for a repeated key. */
const mockStripe: any = {}
let mockDb: any
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: new Proxy({}, { get: (_t, key) => mockStripe[key as string] }) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: jest.fn() } }))

import { refundEscrow, releaseEscrow, resumeSettlement } from '@/lib/services/escrowSettlement'
import { stripeWebhookHandlers } from '@/lib/stripe/handlers'

const admin = { actor: 'admin' as const }
let refunds: any[]
let nextStatus: string
let loseAnswer: boolean
const answers = new Map<string, any>()
const row = () => mockDb.tables.escrow_transactions[0]
const created = () => mockStripe.refunds.create.mock.calls.length
const event = (type = 'charge.refunded', object: any = { payment_intent: 'pi_1', refunded: true, amount_refunded: 12000 }) =>
  stripeWebhookHandlers[type]({ id: 'evt_1', type, data: { object } } as any)

beforeEach(() => {
  for (const level of ['error', 'info', 'warn'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  refunds = []
  nextStatus = 'pending'
  loseAnswer = false
  answers.clear()
  mockDb = fakeSupabase({
    escrow_transactions: [{
      id: 'a', status: 'paid', lock_version: 0, stripe_payment_intent_id: 'pi_1', partner_id: 'partner-1', ponudba_id: 'offer-1',
      amount_total_cents: 12000, commission_cents: 1200, payout_cents: 10800,
    }],
    obrtnik_profiles: [{ id: 'partner-1', stripe_account_id: 'acct_1' }],
  })
  const pi = { id: 'pi_1', status: 'succeeded', amount_received: 12000, latest_charge: 'ch_1', transfer_group: 'offer-1' }
  Object.assign(mockStripe, {
    paymentIntents: { retrieve: jest.fn(async () => pi), cancel: jest.fn() },
    accounts: { retrieve: async () => ({ id: 'acct_1', payouts_enabled: true }) },
    transfers: { list: async () => ({ data: [] }), create: jest.fn(async () => ({ id: 'tr_1' })) },
    refunds: {
      list: jest.fn(async ({ limit, starting_after }: any) => {
        const start = starting_after ? refunds.findIndex((r) => r.id === starting_after) + 1 : 0
        return { data: refunds.slice(start, start + limit).map((r) => ({ ...r })), has_more: start + limit < refunds.length }
      }),
      create: jest.fn(async (p: any, { idempotencyKey }: any) => {
        if (answers.has(idempotencyKey)) return answers.get(idempotencyKey)
        const left = 12000 - refunds.filter((r) => !['failed', 'canceled'].includes(r.status)).reduce((s, r) => s + r.amount, 0)
        if (left <= 0) throw Object.assign(new Error('refunded'), { type: 'StripeInvalidRequestError', code: 'charge_already_refunded' })
        const refund = { id: `re_${refunds.length + 1}`, status: nextStatus, amount: left, metadata: p.metadata }
        refunds.push(refund)
        answers.set(idempotencyKey, { ...refund })
        if (loseAnswer) throw Object.assign(new Error('timeout'), { type: 'StripeConnectionError' })
        return { ...refund }
      }),
    },
  })
})

describe.each(['pending', 'requires_action'])('a refund that is %s', (status) => {
  beforeEach(() => { nextStatus = status })

  it('is not refunded, and nobody can repeat or release it', async () => {
    await expect(refundEscrow('a', 'paid', admin)).resolves.toEqual({ escrowId: 'a', status: 'releasing', refundPending: true })
    expect(row()).toMatchObject({ status: 'releasing', stripe_refund_id: 're_1' })
    expect(row().refunded_at).toBeUndefined()
    await expect(refundEscrow('a', 'paid', admin)).rejects.toMatchObject({ status: 409 })
    await expect(releaseEscrow('a', 'paid', admin)).rejects.toMatchObject({ status: 409 })
    expect(created()).toBe(1)
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
  })

  it('is finished by the cron only after Stripe confirmed it', async () => {
    await refundEscrow('a', 'paid', admin)
    await expect(resumeSettlement('a')).resolves.toMatchObject({ refundPending: true })
    expect(row().status).toBe('releasing')
    refunds[0].status = 'succeeded'
    await expect(resumeSettlement('a')).resolves.toMatchObject({ status: 'refunded' })
    expect(row()).toMatchObject({ status: 'refunded', stripe_refund_id: 're_1' })
    expect(created()).toBe(1)
  })

  it('is finished by the webhook only after Stripe confirmed it', async () => {
    await refundEscrow('a', 'paid', admin)
    await event()
    await event('charge.refund.updated', { payment_intent: 'pi_1' })
    expect(row().status).toBe('releasing')
    refunds[0].status = 'succeeded'
    await event('charge.refund.updated', { payment_intent: 'pi_1' })
    expect(row()).toMatchObject({ status: 'refunded', stripe_refund_id: 're_1' })
  })

  it('keeps a dispute claimed', async () => {
    row().status = 'disputed'
    await expect(refundEscrow('a', 'disputed', admin)).resolves.toMatchObject({ status: 'resolving', refundPending: true })
    expect(row().status).toBe('resolving')
  })
})

it.each(['failed', 'canceled'])('a pending refund that ends %s goes back to an admin, who can try again', async (status) => {
  await refundEscrow('a', 'paid', admin)
  refunds[0].status = status
  await event('charge.refund.updated', { payment_intent: 'pi_1' })
  expect(row().status).toBe('releasing')
  await expect(resumeSettlement('a')).rejects.toMatchObject({ status: 402 })
  expect(row().status).toBe('paid')
  expect(created()).toBe(1)

  nextStatus = 'succeeded'
  await expect(refundEscrow('a', 'paid', admin)).resolves.toMatchObject({ status: 'refunded' })
  expect(row().stripe_refund_id).toBe('re_2')
})

it('does not refund again after a lost answer', async () => {
  loseAnswer = true
  await expect(refundEscrow('a', 'paid', admin)).rejects.toThrow('timeout')
  expect(row().status).toBe('releasing')
  refunds[0].status = 'succeeded'
  await expect(resumeSettlement('a')).resolves.toMatchObject({ status: 'refunded' })
  expect(created()).toBe(1)
})

it('waits for the check when Stripe says that somebody was faster', async () => {
  refunds.push({ id: 're_hand', status: 'pending', amount: 12000 })
  mockStripe.refunds.list.mockResolvedValueOnce({ data: [] })
  await expect(refundEscrow('a', 'paid', admin)).resolves.toMatchObject({ refundPending: true })
  expect(row().status).toBe('releasing')
  refunds[0].status = 'succeeded'
  await expect(resumeSettlement('a')).resolves.toMatchObject({ status: 'refunded' })
})

it('takes over a refund made in Stripe instead of adding one', async () => {
  refunds.push(...Array.from({ length: 120 }, (_, i) => ({ id: `re_f${i}`, status: 'failed', amount: 12000 })), { id: 're_hand', status: 'succeeded', amount: 12000 })
  await expect(refundEscrow('a', 'paid', admin)).resolves.toMatchObject({ status: 'refunded' })
  expect(row().stripe_refund_id).toBe('re_hand')
  expect(created()).toBe(0)
})

it('counts an earlier partial refund only when it is confirmed', async () => {
  refunds.push({ id: 're_part', status: 'pending', amount: 2000 })
  nextStatus = 'succeeded'
  await expect(refundEscrow('a', 'paid', admin)).resolves.toMatchObject({ refundPending: true })
  expect(refunds.map((r) => r.amount)).toEqual([2000, 10000])
})

it('a pending refund made in Stripe stops the payout', async () => {
  refunds.push({ id: 're_hand', status: 'pending', amount: 12000 })
  await event()
  expect(row()).toMatchObject({ status: 'paid', stripe_release_status: 'review' })
  await expect(releaseEscrow('a', 'paid', { actor: 'customer' })).rejects.toMatchObject({ status: 409 })
  await expect(releaseEscrow('a', 'paid', admin)).rejects.toMatchObject({ status: 409 })
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('the webhook of a cancelled authorisation still closes the escrow', async () => {
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'canceled' })
  await event()
  expect(row().status).toBe('refunded')
})

it('does not take our refund of the rest for the whole amount when the earlier partial one fails', async () => {
  refunds.push({ id: 're_part', status: 'pending', amount: 2000 })
  nextStatus = 'succeeded'
  await refundEscrow('a', 'paid', admin)
  refunds[0].status = 'failed'

  await event('charge.refund.updated', { payment_intent: 'pi_1' })
  expect(row().status).toBe('releasing')
  await expect(resumeSettlement('a')).rejects.toMatchObject({ status: 402 })
  expect(row().status).toBe('paid')
  expect(created()).toBe(1)

  await expect(refundEscrow('a', 'paid', admin)).resolves.toMatchObject({ status: 'refunded' })
  expect(refunds.map((r) => [r.amount, r.status])).toEqual([[2000, 'failed'], [10000, 'succeeded'], [2000, 'succeeded']])
})

it('a succeeded refund of a smaller amount does not confirm the whole', async () => {
  mockStripe.refunds.create.mockResolvedValueOnce({ id: 're_small', status: 'succeeded', amount: 5000 })
  await expect(refundEscrow('a', 'paid', admin)).resolves.toMatchObject({ refundPending: true })
  expect(row().status).toBe('releasing')
})
