/** Both inquiry routes hold back craftsman messages only while approval is on. */
const inserts: Array<{ table: string; row: any }> = []
const push = jest.fn(async () => {})
const matchPartners = jest.fn(async (..._args: any[]) => ({ matches: [{ partnerId: 'm1' }] }))
const enqueue = jest.fn(async (..._args: any[]) => {})
const send = jest.fn(async (..._args: any[]) => ({ data: { id: 'mail' }, error: null }))

jest.mock('@/lib/supabase-admin', () => {
  const from = (table: string) => {
    let inserting = false
    const list = table === 'profiles' ? [{ id: 'm1', email: 'mojster@example.com' }] : []
    const one = () => ({
      data: table === 'categories' ? { id: 'c1' } : inserting ? { id: 'p1', narocnik_id: 'u1', title: 'Popravilo', status: 'odprto' } : null,
      error: null,
    })
    const query: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => void) => resolve({ data: list, error: null })
        if (prop === 'single' || prop === 'maybeSingle') return async () => one()
        if (prop === 'insert') return (row: unknown) => { inserting = true; inserts.push({ table, row }); return query }
        return () => query
      },
    })
    return query
  }
  return { supabaseAdmin: { from } }
})
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }),
}))
jest.mock('@/lib/csrf/with-csrf', () => ({ withCsrf: (h: unknown) => h }))
jest.mock('@/lib/rate-limit/with-rate-limit', () => ({ withRateLimit: (_l: unknown, h: unknown) => h }))
jest.mock('@/lib/rate-limit/limiters', () => ({ inquiryLimiter: {} }))
jest.mock('@/lib/categories/resolve', () => ({
  ...jest.requireActual('@/lib/categories/resolve'),
  resolveCategory: async () => ({ id: 'c1', autoAssigned: false }),
}))
jest.mock('@/lib/dal/locations', () => ({ getOrCreateLocation: async (c: string) => c }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: async () => null }))
jest.mock('@/lib/agents/matching/smartMatchingAgent', () => ({
  matchPartnersForRequest: (...a: any[]) => matchPartners(...a),
}))
jest.mock('@/lib/push-notifications', () => ({ sendPushToObrtnikiByCategory: () => push() }))
jest.mock('@/lib/notifications', () => ({ sendNotification: async () => {} }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: (...a: any[]) => enqueue(...a) }))
jest.mock('@/lib/analytics/funnel', () => ({ trackFunnelEvent: () => {}, FUNNEL_EVENTS: {} }))
jest.mock('@/lib/email/email-logs', () => ({ writeEmailLog: async () => {} }))
jest.mock('@/lib/resend', () => ({
  getResendClient: () => ({ emails: { send: (...a: any[]) => send(...a) } }),
  getDefaultFrom: () => 'x@example.com',
  resolveEmailRecipients: (to: string) => ({ to }),
}))
jest.mock('@/lib/email/security', () => ({
  ...jest.requireActual('@/lib/email/security'),
  checkEmailRateLimit: async () => ({ allowed: true }),
}))

// Vercel may freeze the function after the response: only work handed to `after` is certain to run
const later: Array<() => Promise<void>> = []
let insideRequest = false
jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: (work: () => Promise<void>) => {
    if (!insideRequest) throw new Error('outside a request scope')
    later.push(work)
  },
}))

import { NextRequest } from 'next/server'
import { POST as authenticated } from '@/app/api/povprasevanje/route'
import { POST as guest } from '@/app/api/povprasevanje/public/route'

const submit = async (handler: any) => {
  const res = await handler(new NextRequest('http://localhost/api/povprasevanje', {
    method: 'POST',
    // jest workers lose crypto.randomUUID (jest.config.cjs globals), which the guest route uses without this header
    headers: { 'x-vercel-id': 'test' },
    body: JSON.stringify({ storitev: 'Vodovod', lokacija: 'Ljubljana', opis: 'Popravilo pipe v kopalnici', stranka_email: 'stranka@example.com', stranka_telefon: '040111222' }),
  }))
  await new Promise((r) => setTimeout(r, 20)) // let fire-and-forget sends run
  return res
}
const toCraftsman = () =>
  [...send.mock.calls, ...enqueue.mock.calls.map((c) => [c[1]])].filter(([m]) => m?.to === 'mojster@example.com')
const inquiryRow = () => inserts.find((i) => i.table === 'povprasevanja')!.row

beforeEach(() => {
  jest.clearAllMocks()
  inserts.length = 0
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  delete process.env.CONCIERGE_APPROVAL_ENABLED
  jest.restoreAllMocks()
})

describe.each([['authenticated', authenticated], ['guest', guest]])('%s inquiry', (_name, handler) => {
  it('flag off: sends as before and does not mention approval_state', async () => {
    expect((await submit(handler)).status).toBeLessThan(300)
    expect(inquiryRow()).not.toHaveProperty('approval_state')
    expect(push).toHaveBeenCalledTimes(1)
    expect(toCraftsman().length).toBeGreaterThan(0)
  })

  it('flag on: saves as pending and contacts no craftsman', async () => {
    process.env.CONCIERGE_APPROVAL_ENABLED = 'true'
    expect((await submit(handler)).status).toBeLessThan(300)
    expect(inquiryRow().approval_state).toBe('pending')
    expect(push).not.toHaveBeenCalled()
    expect(matchPartners).not.toHaveBeenCalled() // it notifies as well
    expect(toCraftsman()).toEqual([])
  })
})

describe.each([['authenticated', authenticated], ['guest', guest]])('%s inquiry', (_name, handler) => {
  beforeEach(() => { insideRequest = true; later.length = 0 })
  afterEach(() => { insideRequest = false })

  it('leaves no unawaited work behind, and hands the rest to `after`', async () => {
    expect((await submit(handler)).status).toBeLessThan(300)
    expect(push).not.toHaveBeenCalled()
    await Promise.all(later.map((work) => work()))
    // No timers here: everything must be done once the handed-over work is
    expect(push).toHaveBeenCalledTimes(1)
    expect(toCraftsman().length).toBeGreaterThan(0)
  })

  it('a failed message does not hold back the others', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    push.mockRejectedValueOnce(new Error('push down'))
    expect((await submit(handler)).status).toBeLessThan(300)
    await Promise.all(later.map((work) => work()))
    expect(error).toHaveBeenCalled()
    expect(toCraftsman().length).toBeGreaterThan(0)
  })
})

it('guest inquiry: waits until craftsman emails are sent and logs a refused one', async () => {
  insideRequest = true
  later.length = 0
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await submit(guest)
    let sent = false
    send.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 30))
      sent = true
      return { data: null, error: { message: 'refused' } } as any
    })
    await Promise.all(later.map((work) => work()))
    expect(sent).toBe(true)
    expect(error).toHaveBeenCalledWith('[public] Craftsman email failed:', expect.objectContaining({ craftsmanId: 'm1' }))
  } finally {
    insideRequest = false
  }
})

describe('administrator', () => {
  const toAdmin = () => enqueue.mock.calls.filter(([, m]) => m?.template === 'inquiry_admin_notification')
  afterEach(() => { delete process.env.ADMIN_EMAIL })

  it('is told about an inquiry from a signed-in customer', async () => {
    process.env.ADMIN_EMAIL = 'admin@example.com'
    expect((await submit(authenticated)).status).toBe(201)
    expect(toAdmin()).toHaveLength(1)
    expect(toAdmin()[0][1]).toMatchObject({ to: 'admin@example.com', povprasevanjeId: 'p1', title: 'Popravilo' })
  })

  it('failure does not fail the inquiry or hold back the craftsman', async () => {
    process.env.ADMIN_EMAIL = 'admin@example.com'
    jest.spyOn(console, 'error').mockImplementation(() => {})
    enqueue.mockRejectedValueOnce(new Error('queue down')).mockRejectedValueOnce(new Error('queue down'))
    expect((await submit(authenticated)).status).toBe(201)
    expect(toCraftsman().length).toBeGreaterThan(0)
  })

  it('is not written to when no address is set', async () => {
    await submit(authenticated)
    expect(toAdmin()).toEqual([])
  })
})
