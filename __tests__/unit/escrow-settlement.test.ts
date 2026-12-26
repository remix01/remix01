/** @jest-environment node */
jest.mock('@/lib/stripe/testMode', () => ({ stripeTestMode: () => true }))
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockDb: { current: any } = { current: null }
const mockStripe: any = {
  paymentIntents: { retrieve: jest.fn(), capture: jest.fn(), cancel: jest.fn(), create: jest.fn() },
  transfers: { list: jest.fn(), create: jest.fn() },
  refunds: { create: jest.fn(), retrieve: jest.fn() },
  accounts: { retrieve: jest.fn() },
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
  id: 'esc-1', status: 'paid', user_id: 'customer-1', lock_version: 0, stripe_payment_intent_id: 'pi_1', partner_id: 'partner-1',
  inquiry_id: 'req-1', amount_total_cents: 10000, commission_cents: 1000, payout_cents: 9000, commission_rate: 0.1, ...over,
})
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
  mockStripe.charges = { retrieve: jest.fn().mockResolvedValue({
    captured: true, amount_refunded: 0, amount_captured: 10000, currency: 'eur', payment_intent: 'pi_1', livemode: false,
  }) }
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', livemode: false, amount: 10000, currency: 'eur', amount_capturable: 10000, status: 'requires_capture' })
  mockStripe.paymentIntents.capture.mockResolvedValue({ id: 'pi_1', livemode: false, status: 'succeeded', amount: 10000, amount_received: 10000, currency: 'eur', latest_charge: 'ch_1' })
  mockStripe.accounts.retrieve.mockResolvedValue({ id: 'acct_1', payouts_enabled: true, details_submitted: true, charges_enabled: true, capabilities: { transfers: 'active' } })
  mockStripe.transfers.list.mockResolvedValue({ data: [] })
  mockStripe.transfers.create.mockResolvedValue({ id: 'tr_1' })
  mockStripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'succeeded' })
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

    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', livemode: false, status: 'succeeded', amount: 10000, amount_received: 10000, currency: 'eur', latest_charge: 'ch_1' })
    mockStripe.transfers.list.mockResolvedValue({ data: [{ id: 'tr_lost', reversed: false, destination: 'acct_1', source_transaction: 'ch_1', currency: 'eur', amount: 9000, amount_reversed: 0 }] })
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
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded' })
    await refundEscrow('esc-1', 'paid', ctx)
    expect(escrow()).toMatchObject({ status: 'refunded', stripe_refund_id: 're_1' })
  })

  it('does not mark a failed refund as refunded', async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded' })
    mockStripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'failed' })
    await expect(refundEscrow('esc-1', 'paid', ctx)).rejects.toMatchObject({ status: 402 })
    expect(escrow().status).toBe('paid')
  })

  it('refuses when the craftsman was already paid', async () => {
    mockStripe.transfers.list.mockResolvedValue({ data: [{ id: 'tr_1', reversed: false }] })
    await expect(refundEscrow('esc-1', 'paid', ctx)).rejects.toMatchObject({ status: 409 })
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
  })
})

describe('sync with Stripe', () => {
  it('marks an authorised payment paid and is repeatable', async () => {
    setup({ status: 'pending' })
    const pi = { id: 'pi_1', status: 'requires_capture' as const, amount: 10000, amount_capturable: 10000, currency: 'eur' }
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
  mockDb.current.tables.escrow_audit_log.push({ transaction_id: 'esc-1', action: 'release_approved',
    new_state: { actor: 'customer', actor_id: 'customer-1', version: 0, intent: 'pi_1', partner: 'partner-1', amount: 10000, net: 9000 } })
  const results = await Promise.all([commissionService.retryFailedTransfers(), commissionService.retryFailedTransfers()])
  expect(results.map((r) => r.retried)).toEqual([1, 1])
  expect(results[0].succeeded + results[1].succeeded).toBe(1)
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
  expect(escrow().status).toBe('released')
  expect(commissions()).toHaveLength(1)
})

it('does not convert a bare retry marker into a human approval', async () => {
  setup({ stripe_release_status: 'release' })
  await commissionService.retryFailedTransfers()
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('rejects a pending refund as a final refund', async () => {
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'succeeded' })
  mockStripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'pending' })
  mockStripe.refunds.retrieve.mockResolvedValue({ id: 're_1', status: 'pending' })
  await expect(refundEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
  expect(escrow().status).not.toBe('refunded')
})

it('does not release on a disputed Stripe charge', async () => {
  mockStripe.charges = { retrieve: jest.fn().mockResolvedValue({ disputed: true }) }
  await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('a capture webhook records held funds and never releases them', async () => {
  const pi = { id: 'pi_1', status: 'succeeded' as const, latest_charge: 'ch_1', amount_received: 10000, currency: 'eur' }
  await syncEscrowWithPaymentIntent(pi, 'webhook')
  expect(escrow()).toMatchObject({ status: 'paid', stripe_capture_status: 'captured', stripe_charge_id: 'ch_1' })
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('an authorization remains eligible for the pre-expiry capture cron', async () => {
  setup({ status: 'pending', stripe_capture_status: null })
  await syncEscrowWithPaymentIntent({ id: 'pi_1', status: 'requires_capture', amount: 10000, amount_capturable: 10000, currency: 'eur' }, 'stripe')
  expect(escrow().stripe_capture_status).toBeNull()
})

it('an unrelated Stripe transfer cannot release an unapproved escrow', async () => {
  const { applyStripePaymentEvent } = await import('@/lib/services/paymentStateService')
  await applyStripePaymentEvent({ stripeEvent: { id: 'evt_x', type: 'transfer.created' },
    paymentIntentId: 'pi_1', eventKind: 'transfer_created', extraFields: { stripe_transfer_id: 'tr_unrelated' } })
  expect(escrow().status).toBe('paid')
})

it('does not reissue a reversed transfer during recovery', async () => {
  mockStripe.transfers.list.mockResolvedValue({ data: [{ id: 'tr_reversed', reversed: true }] })
  await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('rejects capture when the Stripe authorization differs from the accepted total', async () => {
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', status: 'requires_capture', amount: 9000, currency: 'eur' })
  await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
  expect(mockStripe.paymentIntents.capture).not.toHaveBeenCalled()
})

it('does not claim pending payout without a saved human decision', async () => {
  const from = mockDb.current.client.from
  mockDb.current.client.from = (table: string) => table === 'escrow_audit_log'
    ? { insert: async () => ({ error: { code: 'fixture' } }) } : from(table)
  await expect(releaseEscrow('esc-1', 'paid', ctx)).rejects.toThrow()
  expect(escrow().stripe_release_status).not.toBe('release')
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('rejects a partial authorization before showing paid state', async () => {
  setup({ status: 'pending' })
  const intent = { id: 'pi_1', status: 'requires_capture' as const, amount: 10000, amount_capturable: 100, currency: 'eur' }
  await expect(syncEscrowWithPaymentIntent(intent, 'stripe')).rejects.toThrow()
  expect(escrow().status).toBe('pending')
})

function loseClaimResponseOnce(match: (payload: any) => boolean) {
  const from = mockDb.current.client.from
  let lost = false
  mockDb.current.client.from = (table: string) => {
    const query = from(table)
    if (table !== 'escrow_transactions') return query
    const update = query.update
    query.update = (payload: any) => {
      update(payload)
      if (!lost && match(payload)) {
        const single = query.maybeSingle
        query.maybeSingle = async () => {
          const result = await single()
          if (!result.data) return result
          lost = true
          return {data:null,error:{code:'08006',message:'Synthetic response lost after commit'}}
        }
      }
      return query
    }
    return query
  }
}

it('recovers when the initial release claim commits but its response is lost', async () => {
  loseClaimResponseOnce(payload => payload.status === 'releasing')
  await expect(releaseEscrow('esc-1','paid',ctx)).rejects.toThrow()
  expect(escrow()).toMatchObject({status:'releasing',lock_version:1})
  await expect(resumeSettlement('esc-1')).resolves.toMatchObject({status:'released'})
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
})

it('recovers again when a recovery claim commits but its response is lost', async () => {
  mockStripe.transfers.create.mockRejectedValueOnce(stripeError('StripeConnectionError'))
  await expect(releaseEscrow('esc-1','paid',ctx)).rejects.toThrow()
  loseClaimResponseOnce(payload => payload.lock_version === 2)
  await expect(resumeSettlement('esc-1')).rejects.toThrow()
  expect(escrow()).toMatchObject({status:'releasing',lock_version:2})
  mockStripe.transfers.create.mockResolvedValue({id:'tr_recovered'})
  await expect(resumeSettlement('esc-1')).resolves.toMatchObject({status:'released'})
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(2)
})

it('an approval write failure cannot leave a claim without recoverable approval', async () => {
  const from=mockDb.current.client.from
  mockDb.current.client.from=(table:string)=>{
    const query=from(table)
    if(table==='escrow_audit_log')query.insert=async()=>({error:{code:'08006'}})
    return query
  }
  await expect(releaseEscrow('esc-1','paid',ctx)).rejects.toMatchObject({status:503})
  expect(escrow()).toMatchObject({status:'paid',lock_version:0})
  expect(mockStripe.paymentIntents.capture).not.toHaveBeenCalled()
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('pays an onboarded transfer-only account without card-charge capability', async () => {
  mockStripe.accounts.retrieve.mockResolvedValue({id:'acct_1',payouts_enabled:true,details_submitted:true,charges_enabled:false,capabilities:{transfers:'active'}})
  await expect(releaseEscrow('esc-1','paid',ctx)).resolves.toMatchObject({status:'released'})
  expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
})

it.each(['pending','inactive',undefined])('does not pay without verified active transfers capability: %s',async capability=>{
 mockStripe.accounts.retrieve.mockResolvedValue({id:'acct_1',payouts_enabled:true,details_submitted:true,charges_enabled:true,capabilities:{transfers:capability}})
 await expect(releaseEscrow('esc-1','paid',ctx)).resolves.toMatchObject({payoutPending:true,status:'paid'})
 expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})

it('an abandoned customer approval cannot shadow a valid finance decision after a dispute',async()=>{
 setup({status:'disputed'})
 mockDb.current.tables.escrow_audit_log.push({transaction_id:'esc-1',action:'release_approved',new_state:{actor:'customer',actor_id:'customer-1',version:1,partner:'partner-1',intent:'pi_1',amount:10000,net:9000}})
 await expect(releaseEscrow('esc-1','disputed',{actor:'admin',actorId:'finance-1'})).resolves.toMatchObject({status:'released'})
 expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
})
