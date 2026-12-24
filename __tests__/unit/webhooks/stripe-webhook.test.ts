import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
const handler = jest.fn(async (_event: unknown) => {})

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => db.client.from(t) } }))
jest.mock('@/lib/env', () => ({ assertEnv: () => {}, env: {} }))
jest.mock('@/lib/stripe', () => ({
  constructStripeEvent: (body: Buffer, sig: string) => {
    if (sig !== 'ok') throw new Error('bad signature')
    return JSON.parse(body.toString())
  },
}))
jest.mock('@/lib/stripe/handlers', () => ({ stripeWebhookHandlers: { 'charge.refunded': (e: unknown) => handler(e) } }))

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/webhooks/stripe/route'

const send = (sig = 'ok', type = 'charge.refunded') =>
  POST(new NextRequest('http://localhost/api/webhooks/stripe', {
    method: 'POST', headers: { 'stripe-signature': sig }, body: JSON.stringify({ id: 'evt_1', type }),
  }))
const log = () => db.tables.event_processing_log?.[0]

beforeEach(() => {
  db = fakeSupabase({ event_processing_log: [] }, { event_processing_log: 'idempotency_key' })
  handler.mockReset().mockResolvedValue(undefined)
})

describe('Stripe webhook', () => {
  it('records success and skips the repeated delivery', async () => {
    expect((await send()).status).toBe(200)
    expect(log()).toMatchObject({ status: 'completed', attempts: 1 })
    const again = await send()
    expect(again.status).toBe(200)
    expect((await again.json()).data.skipped).toBe(true)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('answers 500 on failure, keeps the reason and processes the retry', async () => {
    handler.mockRejectedValueOnce(new Error('baza ne odgovarja'))
    expect((await send()).status).toBe(500)
    expect(log()).toMatchObject({ status: 'failed', last_error: 'baza ne odgovarja' })
    expect((await send()).status).toBe(200)
    expect(log()).toMatchObject({ status: 'completed', attempts: 2, last_error: null })
  })

  it('does not run in parallel with a live delivery, nor confirm it', async () => {
    let finish!: () => void
    handler.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    const first = send()
    while (!finish) await new Promise((r) => setTimeout(r, 1))
    expect((await send()).status).toBe(409)
    finish()
    expect((await first).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('takes over an event whose processing died', async () => {
    await send()
    Object.assign(log(), { status: 'processing', claimed_at: new Date(Date.now() - 6 * 60_000).toISOString() })
    expect((await send()).status).toBe(200)
    expect(log()).toMatchObject({ status: 'completed', attempts: 2 })
  })

  it('rejects a bad signature and ignores other event types without a record', async () => {
    expect((await send('forged')).status).toBe(400)
    expect((await send('ok', 'customer.created')).status).toBe(200)
    expect(log()).toBeUndefined()
  })
})
