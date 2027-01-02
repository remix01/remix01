/** @jest-environment node */
/** Offers decide the price of a payment: only the craftsman may send one, only in the own name and only where offers are taken. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
let mockUser: { id: string } | null
const mockSession = { from: (t: string) => mockDb.client.from(t), auth: { getUser: async () => ({ data: { user: mockUser } }) } }
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => mockSession }))
jest.mock('@/lib/rateLimit', () => ({ checkRateLimit: async () => ({ allowed: true }) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/resend', () => ({ getResendClient: () => null, getDefaultFrom: () => '', resolveEmailRecipients: () => ({ to: [] }) }))
jest.mock('@/lib/analytics/funnel', () => ({ trackFunnelEvent: jest.fn(), FUNNEL_EVENTS: {} }))
jest.mock('@/lib/partner/dashboard-summary', () => ({ invalidatePartnerDashboardCache: jest.fn(async () => undefined) }))
jest.mock('@/lib/csrf/with-csrf', () => ({ withCsrf: (handler: unknown) => handler }))

import { GET, POST as createOffer } from '@/app/api/offers/route'
import { POST as createPonudba } from '@/app/api/ponudbe/route'

const OPEN = 'open', CLOSED = 'closed', FOR_BOR = 'for-bor'
const request = (body: object) => new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }) as any
/** Both ways to send an offer: what the browser sends as the craftsman and as the request. */
const ways: Array<[string, (craftsman: string, inquiry: string) => Promise<Response>]> = [
  ['/api/offers', (partner_id, request_id) => createOffer(request({ partner_id, request_id, title: 'Streha', price: 100 }))],
  ['/api/ponudbe', (obrtnik_id, povprasevanje_id) => createPonudba(request({ obrtnik_id, povprasevanje_id, message: 'Pridem jutri', price_estimate: 100 }))],
]
const offersWritten = () => mockDb.writes.filter(({ table }) => table === 'ponudbe')

beforeEach(() => {
  for (const level of ['error', 'warn', 'log'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  mockUser = { id: 'bor' }
  mockDb = fakeSupabase({
    profiles: [{ id: 'ana', role: 'narocnik' }, { id: 'cene', role: 'narocnik' }, { id: 'bor', role: 'partner' }, { id: 'dan', role: 'partner' }, { id: 'vodja', role: 'admin' }],
    obrtnik_profiles: [{ id: 'bor' }, { id: 'dan' }],
    povprasevanja: [
      { id: OPEN, status: 'odprto', obrtnik_id: null, narocnik_id: 'ana' }, { id: CLOSED, status: 'v_teku', obrtnik_id: 'dan', narocnik_id: 'ana' },
      { id: FOR_BOR, status: 'dodeljeno', obrtnik_id: 'bor', narocnik_id: 'ana' },
    ],
    ponudbe: [{ id: 'o1', obrtnik_id: 'dan', povprasevanje_id: OPEN }, { id: 'o2', obrtnik_id: 'bor', povprasevanje_id: 'of-somebody-else' }],
    lead_audit_log: [],
  })
})

describe.each(ways)('%s', (_path, send) => {
  it('saves an offer of the signed-in craftsman', async () => {
    expect((await send('bor', OPEN)).status).toBe(200)
    expect(offersWritten()).toHaveLength(1)
    expect([offersWritten()[0].payload].flat()[0]).toMatchObject({ obrtnik_id: 'bor', povprasevanje_id: OPEN, price_estimate: 100 })
  })

  it.each([
    ['in the name of another craftsman', 'bor', 'dan', OPEN, 403],
    ['from a customer without a craftsman profile', 'cene', 'cene', OPEN, 403],
    ['for a request that does not exist', 'bor', 'bor', 'missing', 404],
    ['for a request that is already taken', 'bor', 'bor', CLOSED, 400],
    ['for a request sent directly to another craftsman', 'dan', 'dan', FOR_BOR, 400],
  ])('refuses one %s', async (_name, user, craftsman, inquiry, status) => {
    mockUser = { id: user }
    expect((await send(craftsman, inquiry)).status).toBe(status)
    expect(offersWritten()).toEqual([])
  })

  it('refuses a visitor', async () => {
    mockUser = null
    expect((await send('bor', OPEN)).status).toBe(401)
    expect(offersWritten()).toEqual([])
  })
})

it('GET /api/offers gives a craftsman the own offers, a customer those for the own requests, and nobody else any', async () => {
  const seen = async (id: string | null, query = '') => {
    mockUser = id ? { id } : null
    const body = await (await GET(new Request(`http://localhost/x${query}`))).json()
    return body.data?.map((o: { id: string }) => o.id) ?? body.error
  }
  expect(await seen('bor')).toEqual(['o2'])
  expect(await seen('bor', '?partner_id=dan')).toEqual(['o2'])
  expect(await seen('ana')).toEqual(['o1'])
  expect(await seen('cene')).toEqual([])
  expect(await seen('vodja', '?partner_id=dan')).toEqual(['o1'])
  expect(await seen(null)).toBe('Unauthorized')
})
