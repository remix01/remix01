/** @jest-environment node */
import { NextRequest } from 'next/server'
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
let mockUser: string | null
let mockReadError = false
const mockNotify = jest.fn(async (..._: any[]) => ({ success: true }))
const mockGeocode = jest.fn(async (..._: any[]): Promise<any> => null)
const mockAI = jest.fn()

const mockFrom = (table: string) => {
  const query = mockDb.client.from(table)
  return mockReadError && table === 'povprasevanja'
    ? Object.assign(query, { maybeSingle: async () => ({ data: null, error: { message: 'down' } }) })
    : query
}
jest.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ from: mockFrom }),
  createClient: async () => ({
    from: mockFrom,
    auth: { getUser: async () => ({ data: { user: mockUser ? { id: mockUser } : null }, error: null }) },
  }),
}))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockFrom(t) } }))
jest.mock('@/lib/notifications', () => ({ sendNotification: (...a: any[]) => mockNotify(...a) }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: (...a: any[]) => mockGeocode(...a) }))
jest.mock('@/lib/features/agentFlags', () => ({ isFeatureEnabled: async (_: string, d: boolean) => d }))
jest.mock('@/lib/rate-limit/limiters', () => ({ checkAIRateLimit: async () => null }))
jest.mock('@/lib/agent/guardrails/rateGuard', () => ({ rateGuard: async () => {} }))
jest.mock('@/lib/observability', () => ({ agentLogger: new Proxy({}, { get: () => () => {} }) }))
jest.mock('@/lib/observability/alerting', () => ({ anomalyDetector: { record: () => {} } }))
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { messages = { create: mockAI } } }))

import { POST } from '@/app/api/agent/match/route'
import { checkPermission } from '@/lib/agent/permissions'
import { matchingService } from '@/lib/services/matchingService'

const ELEKTRIKA = '11111111-1111-4111-8111-111111111111'
const ANINO = '22222222-2222-4222-8222-222222222222'
const BOROVO = '33333333-3333-4333-8333-333333333333'
const NEOBSTOJECE = '44444444-4444-4444-8444-444444444444'

const craftsman = (id: string, extra: Record<string, unknown> = {}, tier = 'start') => ({
  id, business_name: id, location_city: 'Ljubljana', profile: { location_city: 'Ljubljana', subscription_tier: tier },
  is_verified: true, is_available: true, is_busy: false, is_online: false, vacation_mode: false,
  avg_rating: 0, total_reviews: 0, response_time_hours: null, service_radius_km: 25,
  max_active_leads: 3, active_lead_count: 0, daily_lead_limit: 0, daily_leads_today: 0,
  daily_leads_reset_at: null, last_lead_assigned_at: null, service_areas: [],
  obrtnik_categories: [{ category_id: ELEKTRIKA }], ...extra,
})

function seed(craftsmen: any[], request: Record<string, unknown> = {}) {
  const row = (id: string, owner: string) => ({
    id, narocnik_id: owner, obrtnik_id: null, title: 'Menjava vtičnice', category_id: ELEKTRIKA,
    categories: { name: 'Elektrika' }, location_city: 'Ljubljana', urgency: 'normalno', lat: null, lng: null, ...request,
  })
  mockDb = fakeSupabase({
    profiles: [
      { id: 'ana', role: 'narocnik', subscription_tier: 'start' },
      { id: 'bor', role: 'narocnik', subscription_tier: 'start' },
      { id: 'brez-vloge', role: null, subscription_tier: 'start' },
      { id: 'mojster-1', role: 'obrtnik', subscription_tier: 'start' },
      { id: 'mojster-2', role: 'obrtnik', subscription_tier: 'pro' },
      { id: 'admin', role: 'admin', subscription_tier: 'start' },
    ],
    povprasevanja: [row(ANINO, 'ana'), row(BOROVO, 'bor')],
    obrtnik_profiles: craftsmen,
  })
}

async function match(body: unknown, user: string | null = 'ana') {
  mockUser = user
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  const res = await POST(new NextRequest('https://x.test/api/agent/match', { method: 'POST', body: raw }))
  return { status: res.status, body: await res.json() }
}
const writtenTables = () => mockDb.writes.map((w) => w.table)

beforeEach(() => {
  jest.clearAllMocks()
  mockReadError = false
  for (const m of ['log', 'warn', 'error'] as const) jest.spyOn(console, m).mockImplementation(() => {})
  seed([craftsman('mojster-1'), craftsman('mojster-2', {}, 'pro')])
})
afterAll(() => {
  // No case above may have called an AI model or the paid geocoder
  expect(mockAI).not.toHaveBeenCalled()
})

describe('POST /api/agent/match: access', () => {
  it('serves the owner', async () => {
    const res = await match({ povprasevanjeId: ANINO })
    expect(res.status).toBe(200)
    expect(res.body.matches.map((m: any) => m.obrtnikId).sort()).toEqual(['mojster-1', 'mojster-2'])
    expect((await match({ povprasevanjeId: BOROVO }, 'bor')).status).toBe(200)
  })

  it('refuses a guest', async () => {
    expect((await match({ povprasevanjeId: ANINO }, null)).status).toBe(401)
    expect(mockDb.writes).toEqual([])
  })

  it.each([
    ['another customer', 'bor', ANINO],
    ['the first customer on the second request', 'ana', BOROVO],
    ['a craftsman', 'mojster-1', ANINO],
    ['a craftsman with PRO', 'mojster-2', ANINO],
    ['an admin, who has other tools', 'admin', ANINO],
    ['an id that does not exist', 'ana', NEOBSTOJECE],
  ])('refuses %s before reading craftsmen or writing anything', async (_, user, id) => {
    const from = jest.spyOn(mockDb.client, 'from')
    const res = await match({ povprasevanjeId: id }, user)
    expect(res).toEqual({ status: 403, body: { error: 'Nimate dostopa do tega povpraševanja' } })
    expect(from.mock.calls.map(([t]) => t)).not.toContain('obrtnik_profiles')
    expect(mockDb.writes).toEqual([])
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('serves an owner whose profile has no role yet, and only for their own request', async () => {
    mockDb.tables.povprasevanja[0].narocnik_id = 'brez-vloge'
    expect((await match({ povprasevanjeId: ANINO }, 'brez-vloge')).status).toBe(200)
    expect((await match({ povprasevanjeId: BOROVO }, 'brez-vloge')).status).toBe(403)
  })

  it.each([[{}], [{ povprasevanjeId: '' }], [{ povprasevanjeId: 'abc' }], [{ povprasevanjeId: 7 }],
    [{ povprasevanjeId: [ANINO] }], [{ povprasevanjeId: `${ANINO}' or 1=1` }], [null], ['{not json']])(
    'refuses the invalid body %j with 400', async (body) => {
      expect((await match(body)).status).toBe(400)
      expect(mockDb.writes).toEqual([])
    })

  it('gives no data when the owner cannot be read', async () => {
    mockReadError = true
    const res = await match({ povprasevanjeId: ANINO })
    expect(res.status).toBe(500)
    expect(res.body.matches).toBeUndefined()
  })
})

describe('agent.match permission', () => {
  const check = (params: Record<string, any>, id = 'ana', role: any = 'user') =>
    checkPermission('agent.match', params, { user: { id, role } })

  it('allows the owner, and refuses others and a missing id', async () => {
    expect((await check({ povprasevanjeId: ANINO })).allowed).toBe(true)
    expect((await check({ povprasevanjeId: BOROVO })).allowed).toBe(false)
    expect((await check({ povprasevanjeId: ANINO }, 'mojster-1', 'partner')).allowed).toBe(false)
    expect((await check({})).allowed).toBe(false)
  })

  it('does not take a request without an owner for the guest\'s own', async () => {
    mockDb.tables.povprasevanja[0].narocnik_id = null
    expect((await check({ povprasevanjeId: ANINO }, undefined as any, 'guest')).allowed).toBe(false)
  })

  it('refuses when the database is down', async () => {
    mockReadError = true
    expect((await check({ povprasevanjeId: ANINO })).allowed).toBe(false)
  })
})

describe('recommendations only read', () => {
  it('can be repeated without notifications, leads or matching logs', async () => {
    for (let i = 0; i < 3; i++) await match({ povprasevanjeId: ANINO })
    expect(mockNotify).not.toHaveBeenCalled()
    expect(new Set(writtenTables())).toEqual(new Set(['agent_matches'])) // admin statistics
    expect(mockDb.tables.obrtnik_profiles.every((p) => p.active_lead_count === 0 && !p.last_lead_assigned_at)).toBe(true)
  })

  it('alerts nobody when there is nobody in reach', async () => {
    seed([craftsman('mojster-1')], { location_city: 'Koper' })
    const res = await match({ povprasevanjeId: ANINO })
    expect(res).toMatchObject({ status: 200, body: { matches: [], reasoning: expect.stringContaining('ni razpoložljivih mojstrov') } })
    expect(mockNotify).not.toHaveBeenCalled()
  })

  it('says that the town is unknown instead of paying for geocoding', async () => {
    seed([craftsman('mojster-1')], { location_city: 'Zgornji Kašelj' })
    expect((await match({ povprasevanjeId: ANINO })).body.reasoning).toContain('Kraja povpraševanja ne prepoznamo')
    expect(mockGeocode).not.toHaveBeenCalled()
  })

  it.each(['Kranj, HR', 'Češka, Jesenice'])('does not offer Slovenian craftsmen for %s', async (city) => {
    seed([craftsman('mojster-1', { location_city: 'Kranj', service_radius_km: 100 })], { location_city: city })
    const { body } = await match({ povprasevanjeId: ANINO })
    expect(body.matches).toEqual([])
    expect(body.reasoning).toContain('Kraja povpraševanja ne prepoznamo')
    expect(mockGeocode).not.toHaveBeenCalled()
  })

  it('POST /api/matching alerts nobody either and keeps its matchingId', async () => {
    seed([craftsman('mojster-1')])
    expect((await matchingService.findMatches(ANINO, 46.05, 14.5, ELEKTRIKA, 'ana') as any).matchingId).toBeTruthy()
    seed([craftsman('mojster-1')], { location_city: 'Koper' })
    await matchingService.findMatches(ANINO, 45.55, 13.73, ELEKTRIKA, 'ana')
    expect(mockNotify).not.toHaveBeenCalled()
  })
})

describe('honest results', () => {
  it('marks the paid advantage and keeps it out of the shown score', async () => {
    const { matches, reasoning } = (await match({ povprasevanjeId: ANINO })).body
    expect(matches.map((m: any) => [m.obrtnikId, m.paidPlacement])).toEqual([['mojster-2', true], ['mojster-1', false]])
    expect(matches[0].score).toBe(matches[1].score)
    expect(matches[0].reasons).toContain('Ima plačano prednost pri razvrstitvi')
    expect(matches[1].reasons.join()).not.toContain('plačano')
    expect(reasoning).toContain('plačljiv paket')
  })

  it('does not mention a paid advantage when nobody has one', async () => {
    seed([craftsman('mojster-1')])
    expect((await match({ povprasevanjeId: ANINO })).body.reasoning).not.toContain('plačljiv')
  })

  it('recommends a craftsman without reviews and says so', async () => {
    seed([craftsman('nov'), craftsman('ocenjen', { avg_rating: 4.8, total_reviews: 12 })])
    const { matches } = (await match({ povprasevanjeId: ANINO })).body
    expect(matches.map((m: any) => m.obrtnikId)).toEqual(['ocenjen', 'nov'])
    expect(matches[0].reasons).toContain('Ocena strank 4.8/5')
    expect(matches[1].reasons).toContain('Nov na LiftGO, še brez ocen')
    expect(matches[1].reasons.join()).not.toMatch(/Ocena strank|Hitro odgovarja/)
  })

  it('keeps the fields the two result lists read', async () => {
    const { matches } = (await match({ povprasevanjeId: ANINO })).body
    expect(matches[0].reasons.length).toBeGreaterThan(1)
    expect(matches[0].score).toBeGreaterThan(0)
    expect(matches[0]).toEqual(expect.objectContaining({
      obrtnikId: 'mojster-2', obrtknikId: 'mojster-2', businessName: 'mojster-2', score: matches[0].score,
      reasons: matches[0].reasons, estimatedPrice: expect.stringContaining('okvirno'), avgRating: 0,
      locationCity: 'Ljubljana', distanceKm: 0, isVerified: true, categoryMatch: true,
    }))
  })
})
