import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
const sendNotification = jest.fn(async () => ({ success: true }))
const geocodeLocation = jest.fn(async (): Promise<any> => null)

jest.mock('@/lib/supabase/server', () => ({ createAdminClient: () => db.client }))
jest.mock('@/lib/notifications', () => ({ sendNotification: (...a: any[]) => (sendNotification as any)(...a) }))
jest.mock('@/lib/features/agentFlags', () => ({ isFeatureEnabled: async (_: string, d: boolean) => d }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: (...a: any[]) => (geocodeLocation as any)(...a) }))

import { findCraftsmen, matchPartnersForRequest } from '@/lib/agents/matching/smartMatchingAgent'

const ELEKTRIKA = 'cat-elektrika'
const KERAMIKA = 'cat-keramika'

// The shape production really has: town names, no coordinates, no reviews
function craftsman(id: string, city: string | null, category: string | null, extra: Record<string, unknown> = {}) {
  return {
    id, business_name: id, location_city: city, profile: { location_city: city, subscription_tier: 'start' },
    is_verified: true, is_available: true, is_busy: false, is_online: false, vacation_mode: false,
    avg_rating: 0, total_reviews: 0, response_time_hours: null, service_radius_km: 25,
    max_active_leads: 3, active_lead_count: 0, daily_lead_limit: 0, daily_leads_today: 0,
    daily_leads_reset_at: null, last_lead_assigned_at: null, service_areas: [],
    obrtnik_categories: category ? [{ category_id: category }] : [], ...extra,
  }
}

function setup(request: Record<string, unknown>, craftsmen: any[]) {
  db = fakeSupabase({
    povprasevanja: [{ id: 'req', title: 'Delo', category_id: ELEKTRIKA, lat: null, lng: null, ...request }],
    obrtnik_profiles: craftsmen,
  })
  return matchPartnersForRequest({ requestId: 'req' })
}
const ids = (result: { matches: { partnerId: string }[] }) => result.matches.map((m) => m.partnerId)

const PRODUCTION_LIKE = [
  craftsman('lj-elektrika', 'Ljubljana', ELEKTRIKA),
  craftsman('mb-elektrika', 'Maribor', ELEKTRIKA),
  craftsman('skofja-loka-keramika', 'Škofja Loka', KERAMIKA),
  craftsman('brez-kraja', null, ELEKTRIKA),
  craftsman('ptuj-brez-kategorije', 'Ptuj', null, { service_radius_km: 200 }),
]

beforeEach(() => jest.clearAllMocks())

describe('matchPartnersForRequest', () => {
  it('finds the craftsman of the same town from town names alone', async () => {
    const result = await setup({ location_city: 'Ljubljana' }, PRODUCTION_LIKE)
    expect(ids(result)).toEqual(['lj-elektrika'])
    expect(result.matches[0]).toMatchObject({ distanceKm: 0, rank: 1, city: 'Ljubljana' })
    expect(db.tables.matching_logs).toHaveLength(1)
  })

  it('understands "4208 ŠENČUR" and matches a neighbouring town', async () => {
    const result = await setup({ location_city: '4208 ŠENČUR', category_id: KERAMIKA }, PRODUCTION_LIKE)
    expect(ids(result)).toEqual(['skofja-loka-keramika'])
    expect(result.matches[0].distanceKm).toBeGreaterThan(8)
    expect(result.matches[0].distanceKm).toBeLessThan(16)
  })

  it('does not send a Maribor job to Ljubljana', async () => {
    expect(ids(await setup({ location_city: 'Maribor' }, PRODUCTION_LIKE))).toEqual(['mb-elektrika'])
  })

  it('alerts the admins when nobody is in reach', async () => {
    const result = await setup({ location_city: 'Koper' }, PRODUCTION_LIKE)
    expect(result.matches).toEqual([])
    expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: null, type: 'lead_no_match' }))
  })

  it('never treats an unknown location as nearby', async () => {
    expect(ids(await setup({ location_city: 'Zgornji Kašelj' }, PRODUCTION_LIKE))).toEqual([])
    expect(geocodeLocation).toHaveBeenCalledWith('Zgornji Kašelj')
    geocodeLocation.mockResolvedValueOnce({ lat: 46.05, lng: 14.6 })
    expect(ids(await setup({ location_city: 'Zgornji Kašelj' }, PRODUCTION_LIKE))).toEqual(['lj-elektrika'])
  })

  it('uses service areas besides the home town', async () => {
    const areas = [{ city: 'Koper', radius_km: 20, lat: null, lng: null, is_active: true }]
    const result = await setup({ location_city: 'Izola' }, [craftsman('a', 'Ljubljana', ELEKTRIKA, { service_areas: areas })])
    expect(ids(result)).toEqual(['a'])
  })

  it('leaves out craftsmen who are away, busy, unverified or full', async () => {
    const result = await setup({ location_city: 'Ljubljana' }, [
      craftsman('dopust', 'Ljubljana', ELEKTRIKA, { vacation_mode: true }),
      craftsman('zaseden', 'Ljubljana', ELEKTRIKA, { is_busy: true }),
      craftsman('nepreverjen', 'Ljubljana', ELEKTRIKA, { is_verified: false }),
      craftsman('poln', 'Ljubljana', ELEKTRIKA, { active_lead_count: 3 }),
      craftsman('ok', 'Ljubljana', ELEKTRIKA),
    ])
    expect(ids(result)).toEqual(['ok'])
  })

  it('reports a request without a category instead of matching everyone', async () => {
    const result = await setup({ location_city: 'Ljubljana', category_id: null }, PRODUCTION_LIKE)
    expect(result).toMatchObject({ matches: [], error: expect.stringContaining('kategorije') })
  })

  it('ranks the closer craftsman first', async () => {
    const result = await setup({ location_city: 'Kranj' }, [
      craftsman('lj', 'Ljubljana', ELEKTRIKA, { service_radius_km: 50 }),
      craftsman('kr', 'Kranj', ELEKTRIKA),
    ])
    expect(ids(result)).toEqual(['kr', 'lj'])
  })

  it('findCraftsmen follows the same rules without writing anything', async () => {
    await setup({ location_city: 'Koper' }, PRODUCTION_LIKE)
    const before = db.writes.length
    expect((await findCraftsmen({ categoryId: ELEKTRIKA, city: '1000 Ljubljana' })).map((m) => m.partnerId)).toEqual(['lj-elektrika'])
    expect(await findCraftsmen({ categoryId: ELEKTRIKA, city: null })).toEqual([])
    expect(db.writes).toHaveLength(before)
  })
})

test('suspension excludes an otherwise eligible provider', async () => {
  const result = await setup({location_city:'Kranj'},[
    craftsman('ready','Kranj',ELEKTRIKA),
    craftsman('paused','Kranj',ELEKTRIKA,{profile:{location_city:'Kranj',is_suspended:true}}),
  ])
  expect(result.matches.map(m=>m.partnerId)).toEqual(['ready'])
})

it('does not replace the stored inquiry category with a client override', async () => {
  db = fakeSupabase({ povprasevanja: [{id:'req',title:'Synthetic',category_id:ELEKTRIKA,location_city:'Ljubljana',lat:null,lng:null}], obrtnik_profiles:[craftsman('wrong-category','Ljubljana',KERAMIKA)] })
  const result = await matchPartnersForRequest({requestId:'req',categoryId:KERAMIKA})
  expect(result.matches).toEqual([])
  expect(result.error).toBeTruthy()
})
