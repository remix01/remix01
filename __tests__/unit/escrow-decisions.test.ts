/** @jest-environment node */
jest.mock('@/lib/stripe/testMode', () => ({ stripeTestMode: () => true }))
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockDb: { current: any } = { current: null }
const mockDisputeInsert: { current: null | ((row: any) => any) } = { current: null }
const mockStripe: any = {
  paymentIntents: { retrieve: jest.fn(), capture: jest.fn() },
  transfers: { list: jest.fn(), create: jest.fn() },
  refunds: { create: jest.fn(), retrieve: jest.fn() },
  accounts: { retrieve: jest.fn() },
}

jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const query = mockDb.current.client.from(table)
      if (table !== 'escrow_disputes' || !mockDisputeInsert.current) return query
      return Object.assign(query, { insert: async (row: any) => mockDisputeInsert.current!(row) })
    },
  },
}))
jest.mock('@/lib/stripe/client', () => ({ stripe: new Proxy({}, { get: (_t, key) => mockStripe[key as string] }) }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'customer-1' } } }) } }),
}))
jest.mock('@/lib/rateLimit', () => ({ checkRateLimit: async () => ({ allowed: true }) }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: jest.fn() } }))
jest.mock('@/lib/services/paymentReconciliationService', () => ({ reconcilePayments: async () => [] }))
jest.mock('@/lib/services/taskOrchestrator', () => ({ taskOrchestrator: {} }))
jest.mock('@/lib/agents/matching/smartMatchingAgent', () => ({ matchPartnersForRequest: jest.fn() }))

import { POST } from '@/app/api/escrow/dispute/route'
import { GET } from '@/app/api/cron/escrow-auto-release/route'
import { handleReleaseEscrow } from '@/lib/jobs/workers/taskProcessor'
import { ALLOWED_ESCROW_TRANSITIONS } from '@/lib/escrow'

const LONG_AGO = '2020-01-01T00:00:00.000Z'
const setup = (over = {}) => {
  mockDb.current = fakeSupabase({
    escrow_transactions: [{
      id: 'esc-1', status: 'paid', lock_version: 0, stripe_payment_intent_id: 'pi_1', stripe_release_status: null,
      stripe_capture_status: null, user_id: 'customer-1', partner_id: 'partner-1', inquiry_id: 'req-1',
      amount_total_cents: 10000, commission_cents: 1000, payout_cents: 9000, commission_rate: 0.1,
      paid_at: LONG_AGO, release_due_at: LONG_AGO, updated_at: LONG_AGO, ...over,
    }],
    obrtnik_profiles: [{ id: 'partner-1', stripe_account_id: 'acct_1' }],
    escrow_disputes: [], escrow_audit_log: [], commission_logs: [],
  }, { escrow_disputes: 'escrow_id' })
}
const escrow = () => mockDb.current.tables.escrow_transactions[0]
const disputes = () => mockDb.current.tables.escrow_disputes
const dispute = () => POST(new Request('http://localhost/api/escrow/dispute', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ escrowId: 'esc-1', reason: 'Delo ni dokončano' }),
}) as any, undefined as any)
const failOnce = (code = '08006') => {
  mockDisputeInsert.current = () => {
    mockDisputeInsert.current = null
    return { error: { code, message: 'insert failed' } }
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  mockDisputeInsert.current = null
  setup()
  mockStripe.charges = { retrieve: jest.fn().mockResolvedValue({
    captured: true, amount_refunded: 0, amount_captured: 10000, currency: 'eur', payment_intent: 'pi_1', livemode: false,
  }) }
  mockStripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_1', livemode: false, amount: 10000, currency: 'eur', amount_capturable: 10000, status: 'requires_capture' })
  mockStripe.paymentIntents.capture.mockResolvedValue({ id: 'pi_1', livemode: false, status: 'succeeded', amount: 10000, amount_received: 10000, currency: 'eur', latest_charge: 'ch_1' })
  mockStripe.accounts.retrieve.mockResolvedValue({ id: 'acct_1', payouts_enabled: true, details_submitted: true, charges_enabled: true, capabilities: { transfers: 'active' } })
  mockStripe.transfers.list.mockResolvedValue({ data: [] })
  mockStripe.transfers.create.mockResolvedValue({ id: 'tr_1' })
})

describe('opening a dispute', () => {
  it('freezes the payment and saves the record', async () => {
    expect((await dispute()).status).toBe(200)
    expect(escrow().status).toBe('disputed')
    expect(disputes()).toHaveLength(1)
  })

  it('returns to paid when the record cannot be saved, and a retry works', async () => {
    failOnce()
    expect((await dispute()).status).toBe(500)
    expect(escrow().status).toBe('paid')
    expect((await dispute()).status).toBe(200)
    expect(escrow().status).toBe('disputed')
    expect(disputes()).toHaveLength(1)
  })

  it('keeps an already confirmed payout queued after a failed dispute', async () => {
    setup({ stripe_release_status: 'release' })
    failOnce()
    await dispute()
    expect(escrow()).toMatchObject({ status: 'paid', stripe_release_status: 'release' })
  })

  it('stays disputed when the record was saved but the response was lost', async () => {
    mockDisputeInsert.current = (row) => {
      disputes().push(row)
      return { error: { code: '', message: 'fetch failed' } }
    }
    expect((await dispute()).status).toBe(200)
    expect(escrow().status).toBe('disputed')
  })

  it('adds the record when an earlier attempt died in between', async () => {
    setup({ status: 'disputed' })
    expect((await dispute()).status).toBe(200)
    expect(disputes()).toHaveLength(1)
  })

  it('does not lift an existing dispute when a later attempt fails', async () => {
    setup({ status: 'disputed' })
    failOnce()
    expect((await dispute()).status).toBe(500)
    expect(escrow().status).toBe('disputed')
  })

  it('answers 409 to a second dispute and stays disputed', async () => {
    await dispute()
    expect((await dispute()).status).toBe(409)
    expect(escrow().status).toBe('disputed')
    expect(disputes()).toHaveLength(1)
  })

  it('does not let other code, such as a webhook, lift a dispute', () => {
    expect(ALLOWED_ESCROW_TRANSITIONS.disputed).not.toContain('paid')
  })
})

describe('time alone never pays the craftsman', () => {
  const cron = () => GET(new Request('http://localhost/api/cron/escrow-auto-release', {
    headers: { authorization: 'Bearer test-secret' },
  }) as any)
  const previous = process.env.CRON_SECRET
  beforeAll(() => { process.env.CRON_SECRET = 'test-secret' })
  afterAll(() => { if (previous === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previous })

  it('collects an old, unconfirmed payment but keeps it held', async () => {
    const response = await cron()
    expect(response.status).toBe(200)
    expect(mockStripe.paymentIntents.capture).toHaveBeenCalledTimes(1)
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
    expect(mockStripe.refunds.create).not.toHaveBeenCalled()
    expect(escrow()).toMatchObject({ status: 'paid', stripe_capture_status: 'captured' })

    await cron()
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
    expect(escrow().status).toBe('paid')
  })

  it('still finishes a release that a person had confirmed', async () => {
    setup({ status: 'releasing', stripe_release_status: 'release' })
    mockDb.current.tables.escrow_audit_log.push({ transaction_id: 'esc-1', action: 'release_approved',
      new_state: { actor: 'customer', actor_id: 'customer-1', version: 0, intent: 'pi_1', partner: 'partner-1', amount: 10000, net: 9000 } })
    await cron()
    expect(mockStripe.transfers.create).toHaveBeenCalledTimes(1)
    expect(escrow().status).toBe('released')
  })

  it('a queued release job does not pay', async () => {
    await handleReleaseEscrow({ data: { escrowId: 'esc-1' } } as any)
    expect(mockStripe.transfers.create).not.toHaveBeenCalled()
    expect(escrow().status).toBe('paid')
  })
})

it('a stale release claim alone cannot authorize recovery', async () => {
  setup({ status: 'releasing', stripe_release_status: 'release' })
  const { resumeSettlement } = await import('@/lib/services/escrowSettlement')
  await expect(resumeSettlement('esc-1')).rejects.toThrow()
  expect(mockStripe.transfers.create).not.toHaveBeenCalled()
})
