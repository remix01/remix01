/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

/** The dispute record must say what Stripe confirmed, whoever learns it first. */
const mockStripe: any = {}
const mockFail: { update: ((table: string, payload: any) => boolean | string) | null } = { update: null }
let mockDb: any
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const query = mockDb.client.from(table)
      const update = query.update
      query.update = (payload: any) => {
        const failure = mockFail.update?.(table, payload)
        if (!failure) return update(payload)
        const error = { message: 'connection lost', ...(typeof failure === 'string' && { code: failure }) }
        const broken: any = new Proxy({}, {
          get: (_t, key) => key === 'then'
            ? (ok: any) => Promise.resolve({ data: null, error }).then(ok)
            : () => broken,
        })
        return broken
      }
      return query
    },
  },
}))
jest.mock('@/lib/stripe/client', () => ({ stripe: new Proxy({}, { get: (_t, key) => mockStripe[key as string] }) }))
jest.mock('@/lib/admin-auth', () => ({ requireAdmin: async () => ({ userId: 'admin-1' }) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/eventBus', () => ({ eventBus: { emit: jest.fn() } }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }))
jest.mock('@/lib/rateLimit', () => ({ checkRateLimit: async () => ({ allowed: true }) }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'customer-1' } } }) } }),
}))
jest.mock('@/lib/services/paymentReconciliationService', () => ({ reconcilePayments: async () => [] }))

import { POST as resolve } from '@/app/api/admin/escrow/resolve-dispute/route'
import { POST as openDispute } from '@/app/api/escrow/dispute/route'
import { GET as cronRoute } from '@/app/api/cron/escrow-auto-release/route'
import { stripeWebhookHandlers } from '@/lib/stripe/handlers'
import { paymentStage } from '@/lib/payments/stage'
import { syncDispute } from '@/lib/services/escrowDispute'
import { releaseEscrow } from '@/lib/services/escrowSettlement'

const LONG_AGO = '2020-01-01T00:00:00.000Z'
let refunds: any[]
let transfers: any[]
let nextStatus: string
let payoutsEnabled: boolean
const escrow = () => mockDb.tables.escrow_transactions[0]
const dispute = () => mockDb.tables.escrow_disputes[0]
const post = (body: any) => new Request('http://localhost', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}) as any
const decide = async (resolution = 'full_refund') => {
  const response = await resolve(post({ escrowId: 'esc-1', resolution, adminNotes: 'Pregledano' }))
  return { status: response.status, body: await response.json() }
}
const cron = async () => {
  if (['releasing', 'resolving'].includes(escrow().status)) escrow().updated_at = LONG_AGO
  const response = await cronRoute(new Request('http://localhost', { headers: { authorization: 'Bearer test-secret' } }) as any)
  return response.json()
}
const refundEvent = (index = refunds.length - 1) => stripeWebhookHandlers['charge.refund.updated']({
  id: 'evt_1', type: 'charge.refund.updated', data: { object: { payment_intent: 'pi_1', ...refunds[index] } },
} as any)
const chargeEvent = () => stripeWebhookHandlers['charge.refunded']({
  id: 'evt_2', type: 'charge.refunded', data: { object: { payment_intent: 'pi_1', refunded: true, amount_refunded: 12000 } },
} as any)
const finalAudits = () => mockDb.tables.escrow_audit_log.filter((a: any) => a.action === 'refunded').length

const previous = process.env.CRON_SECRET
beforeAll(() => { process.env.CRON_SECRET = 'test-secret' })
afterAll(() => { if (previous === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previous })

beforeEach(() => {
  for (const level of ['error', 'info', 'warn'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  refunds = []
  transfers = []
  nextStatus = 'pending'
  payoutsEnabled = true
  mockFail.update = null
  mockDb = fakeSupabase({
    escrow_transactions: [{
      id: 'esc-1', status: 'disputed', lock_version: 0, stripe_payment_intent_id: 'pi_1', stripe_release_status: null,
      stripe_capture_status: 'captured', user_id: 'customer-1', partner_id: 'partner-1', ponudba_id: 'offer-1', inquiry_id: 'req-1',
      amount_total_cents: 12000, commission_cents: 1200, payout_cents: 10800, commission_rate: 0.1, paid_at: LONG_AGO, updated_at: LONG_AGO,
    }],
    escrow_disputes: [{ id: 'dis-1', escrow_id: 'esc-1', status: 'open', resolution: null, reason: 'Delo ni dokončano', description: null }],
    obrtnik_profiles: [{ id: 'partner-1', stripe_account_id: 'acct_1' }],
    escrow_audit_log: [], commission_logs: [],
  }, { escrow_disputes: 'escrow_id', commission_logs: 'escrow_id' })
  const pi = { id: 'pi_1', status: 'succeeded', amount_received: 12000, latest_charge: 'ch_1', transfer_group: 'offer-1' }
  Object.assign(mockStripe, {
    paymentIntents: { retrieve: async () => pi },
    accounts: { retrieve: async () => ({ id: 'acct_1', payouts_enabled: payoutsEnabled }) },
    transfers: {
      list: async () => ({ data: transfers }),
      create: jest.fn(async (p: any) => {
        const transfer = { id: 'tr_1', amount: p.amount, amount_reversed: 0, currency: 'eur', destination: p.destination, source_transaction: p.source_transaction, metadata: p.metadata }
        transfers.push(transfer)
        return transfer
      }),
    },
    refunds: {
      list: async () => ({ data: refunds.map((r) => ({ ...r })) }),
      create: jest.fn(async (p: any) => {
        const refund = { id: `re_${refunds.length + 1}`, status: nextStatus, amount: 12000, metadata: p.metadata }
        refunds.push(refund)
        return { ...refund }
      }),
    },
  })
})

describe('refund decided by an admin', () => {
  it('succeeded: resolved at once', async () => {
    nextStatus = 'succeeded'
    expect(await decide()).toMatchObject({ status: 200, body: { newStatus: 'refunded' } })
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', resolution: 'full_refund', resolved_by: 'admin-1', admin_notes: 'Pregledano' })
    expect(dispute().resolved_at).toBeTruthy()
  })

  it.each(['pending', 'requires_action'])('%s: in progress, not resolved', async (status) => {
    nextStatus = status
    expect(await decide()).toMatchObject({ status: 200, body: { newStatus: 'resolving', refundPending: true } })
    expect(dispute()).toMatchObject({ status: 'investigating', resolution: 'full_refund', resolved_by: 'admin-1', admin_notes: 'Pregledano' })
    expect(dispute().resolved_at).toBeUndefined()
    await cron()
    await refundEvent()
    await chargeEvent()
    expect(dispute().status).toBe('investigating')
    expect((await decide()).status).toBe(409)
    expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1)
  })

  it.each([['webhook', refundEvent], ['charge webhook', chargeEvent], ['cron', cron]])('pending, then succeeded: resolved by the %s', async (_name, finish) => {
    await decide()
    refunds[0].status = 'succeeded'
    await finish()
    expect(escrow().status).toBe('refunded')
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', resolved_by: 'admin-1' })
  })

  it.each([
    ['webhook', 'failed', refundEvent], ['webhook', 'canceled', refundEvent], ['cron', 'failed', cron], ['cron', 'canceled', cron],
  ])('pending, then by the %s %s: open again, and a new decision works', async (_name, status, finish) => {
    await decide()
    refunds[0].status = status
    await finish()
    expect(escrow().status).toBe('disputed')
    expect(dispute()).toMatchObject({ status: 'open', resolution: null, resolved_by: null, admin_notes: 'Pregledano' })
    expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1)

    nextStatus = 'succeeded'
    expect((await decide()).status).toBe(200)
    expect(dispute().status).toBe('resolved_narocnik')
    expect(escrow().stripe_refund_id).toBe('re_2')
  })

  it('failed at once: stays open', async () => {
    nextStatus = 'failed'
    expect((await decide()).status).toBe(402)
    expect(escrow().status).toBe('disputed')
    expect(dispute()).toMatchObject({ status: 'open', resolution: null })
  })
})

describe('repeated and simultaneous', () => {
  it('duplicate webhooks settle once and keep the time', async () => {
    await decide()
    refunds[0].status = 'succeeded'
    await refundEvent()
    const { resolved_at } = dispute()
    await refundEvent()
    await chargeEvent()
    expect(dispute().resolved_at).toBe(resolved_at)
    expect(finalAudits()).toBe(1)
  })

  it.each(['succeeded', 'failed'])('webhooks and two crons at once: one result (%s)', async (status) => {
    await decide()
    refunds[0].status = status
    escrow().updated_at = LONG_AGO
    // A webhook that loses against the cron answers 500, and Stripe repeats it
    await Promise.allSettled([refundEvent(), cron(), refundEvent(), cron()])
    await refundEvent()
    await cron()
    expect([escrow().status, dispute().status]).toEqual(status === 'succeeded' ? ['refunded', 'resolved_narocnik'] : ['disputed', 'open'])
    expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1)
    expect(finalAudits()).toBe(status === 'succeeded' ? 1 : 0)
  })

  it('an old failure does not touch a new attempt', async () => {
    await decide()
    refunds[0].status = 'failed'
    await refundEvent(0)
    await decide()
    await refundEvent(0)
    expect(escrow().status).toBe('resolving')
    expect(dispute().status).toBe('investigating')
    refunds[1].status = 'succeeded'
    await refundEvent(1)
    await refundEvent(0)
    expect([escrow().status, dispute().status]).toEqual(['refunded', 'resolved_narocnik'])
  })
})

describe('interrupted between the escrow and the dispute', () => {
  const loseDispute = () => { mockFail.update = (table) => table === 'escrow_disputes' }

  it.each([['repeated webhook', refundEvent], ['cron', cron]])('finished by the %s', async (_name, finish) => {
    await decide()
    refunds[0].status = 'succeeded'
    loseDispute()
    await expect(refundEvent()).rejects.toThrow('connection lost')
    expect([escrow().status, dispute().status]).toEqual(['refunded', 'investigating'])
    mockFail.update = null
    await finish()
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', resolved_by: 'admin-1' })
  })

  it('a decision that was not recorded still settles, and the admin is told', async () => {
    nextStatus = 'succeeded'
    loseDispute()
    expect(await decide()).toMatchObject({ status: 200, body: { success: true, warning: expect.any(String) } })
    mockFail.update = null
    await cron()
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', resolved_by: 'admin-1', admin_notes: 'Pregledano' })
  })

  it('who decided and why survives when only the first write is lost', async () => {
    nextStatus = 'succeeded'
    let lost = 0
    mockFail.update = (table) => table === 'escrow_disputes' && lost++ === 0
    expect((await decide()).body.warning).toBeUndefined()
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', resolved_by: 'admin-1', admin_notes: 'Pregledano' })
  })

  it('a failed refund that could not be reopened is reopened by the cron', async () => {
    await decide()
    refunds[0].status = 'failed'
    loseDispute()
    await refundEvent()
    expect([escrow().status, dispute().status]).toEqual(['disputed', 'investigating'])
    mockFail.update = null
    await cron()
    expect(dispute()).toMatchObject({ status: 'open', resolution: null })
  })

  it('reports to Stripe when the failed refund could not be given back', async () => {
    await decide()
    refunds[0].status = 'failed'
    mockFail.update = (table, payload) => table === 'escrow_transactions' && payload.status === 'disputed'
    await expect(refundEvent()).rejects.toThrow()
    mockFail.update = null
    await refundEvent()
    expect([escrow().status, dispute().status]).toEqual(['disputed', 'open'])
  })
})

describe('a refund that fails after it had succeeded', () => {
  beforeEach(async () => {
    nextStatus = 'succeeded'
    await decide()
    refunds[0].status = 'failed'
  })

  it('opens the dispute again; money moves only after a new decision', async () => {
    await refundEvent(0)
    await refundEvent(0)
    await cron()
    expect(escrow()).toMatchObject({ status: 'disputed', stripe_release_status: 'review', refunded_at: null })
    expect(dispute()).toMatchObject({ status: 'open', resolution: null, resolved_at: null })
    expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1)
    await decide()
    expect([escrow().status, dispute().status]).toEqual(['refunded', 'resolved_narocnik'])
    await refundEvent(0)
    expect(escrow().status).toBe('refunded')
  })

  it('finishes when the first delivery died in between', async () => {
    mockFail.update = (table) => table === 'escrow_disputes'
    await expect(refundEvent(0)).rejects.toThrow('connection lost')
    mockFail.update = null
    await refundEvent(0)
    expect([escrow().status, dispute().status]).toEqual(['disputed', 'open'])
  })

  it('finishes by the cron when Stripe does not repeat the event', async () => {
    mockFail.update = (table) => table === 'escrow_disputes'
    await expect(refundEvent(0)).rejects.toThrow('connection lost')
    expect(dispute().status).toBe('resolved_narocnik')
    mockFail.update = null
    await cron()
    expect([escrow().status, dispute().status]).toEqual(['disputed', 'open'])
  })

  it('a stale repair that closes the record after the failure opens it again', async () => {
    // The first repair was interrupted; the failure arrives between its read and its write
    Object.assign(dispute(), { status: 'investigating', resolved_at: null })
    let failed = false
    mockFail.update = (table, payload) => {
      if (table === 'escrow_disputes' && payload.status === 'resolved_narocnik' && !failed) {
        failed = true
        Object.assign(escrow(), { status: 'disputed', stripe_release_status: 'review' })
      }
      return false
    }
    await syncDispute('esc-1')
    expect(failed).toBe(true)
    expect(dispute()).toMatchObject({ status: 'open', resolution: null, resolved_at: null })
  })

  it('a new decision without notes does not keep the old ones', async () => {
    await refundEvent(0)
    expect(dispute().admin_notes).toBe('Pregledano')
    await resolve(post({ escrowId: 'esc-1', resolution: 'full_refund' }))
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', admin_notes: null })
  })

  it('opens only one of several closed records', async () => {
    mockDb.tables.escrow_disputes.push({ ...dispute(), id: 'dis-0' })
    await refundEvent(0)
    await cron()
    expect(mockDb.tables.escrow_disputes.map((d: any) => d.status).sort()).toEqual(['open', 'resolved_narocnik'])
  })

  it('the offer has a new payment: the case is shown again, and closed after a refund by hand', async () => {
    // uq_escrow_open_per_ponudba
    mockFail.update = (table, payload) => table === 'escrow_transactions' && payload.status === 'disputed' && '23505'
    await refundEvent(0)
    await refundEvent(0)
    await cron()
    expect(escrow()).toMatchObject({ status: 'refunded', stripe_release_status: 'refund_failed' })
    expect(paymentStage(escrow())).toBe('review')
    expect(dispute()).toMatchObject({ status: 'open', resolution: null, resolved_at: null })
    expect(mockDb.tables.escrow_audit_log.filter((a: any) => a.new_state.reason === 'refund_failed')).toHaveLength(1)

    refunds.push({ id: 're_hand', status: 'pending', amount: 12000, metadata: {} })
    await chargeEvent()
    expect(dispute().status).toBe('open')
    refunds[1].status = 'succeeded'
    await refundEvent(1)
    await refundEvent(0)
    expect(escrow()).toMatchObject({ stripe_release_status: 'refund', stripe_refund_id: 're_hand' })
    expect(dispute()).toMatchObject({ status: 'resolved_narocnik', resolution: 'full_refund' })
  })

  it('without a dispute: held for review, nobody but an admin can release it', async () => {
    mockDb.tables.escrow_disputes.length = 0
    await refundEvent(0)
    expect(escrow()).toMatchObject({ status: 'paid', stripe_release_status: 'review' })
    await expect(releaseEscrow('esc-1', 'paid', { actor: 'customer' })).rejects.toMatchObject({ status: 409 })
  })
})

describe('payout decided by an admin', () => {
  it('resolved after the transfer', async () => {
    expect((await decide('release_to_partner')).body).toMatchObject({ newStatus: 'released' })
    expect(dispute()).toMatchObject({ status: 'resolved_obrtnik', resolution: 'release_to_obrtnik', resolved_by: 'admin-1' })
  })

  it('in progress until the craftsman can be paid', async () => {
    payoutsEnabled = false
    expect((await decide('release_to_partner')).body).toMatchObject({ newStatus: 'paid', payoutPending: true })
    expect(dispute()).toMatchObject({ status: 'investigating', resolution: 'release_to_obrtnik' })
    await cron()
    expect(dispute().status).toBe('investigating')
    payoutsEnabled = true
    await releaseEscrow('esc-1', 'paid', { actor: 'system' })
    expect(dispute()).toMatchObject({ status: 'resolved_obrtnik', resolved_by: 'admin-1' })
  })

  it('a new objection meanwhile stops the payout and opens the same record', async () => {
    payoutsEnabled = false
    await decide('release_to_partner')
    const response = await openDispute(post({ escrowId: 'esc-1', reason: 'Nova napaka pri delu', description: 'Pipa pušča' }), undefined as any)
    expect(response.status).toBe(200)
    expect(escrow()).toMatchObject({ status: 'disputed', stripe_release_status: null })
    expect(mockDb.tables.escrow_disputes).toHaveLength(1)
    expect(dispute()).toMatchObject({ status: 'open', resolution: null, description: 'Ponovno odprl naročnik: Nova napaka pri delu\n\nPipa pušča' })
  })
})

it('the cron leaves an undecided dispute alone', async () => {
  dispute().status = 'investigating'
  await cron()
  expect(dispute()).toMatchObject({ status: 'investigating', resolution: null })
  expect(mockStripe.refunds.create).not.toHaveBeenCalled()
})
