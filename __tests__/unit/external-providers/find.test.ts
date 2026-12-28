/** @jest-environment node */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
let brokenTable: string | null = null
const mockGeocode = jest.fn(async () => null)
const mockNotify = jest.fn()
const client = { from: (table: string) => {
  if (table === brokenTable) throw new Error('down')
  return db.client.from(table)
} }

jest.mock('@/lib/supabase/server', () => ({ createAdminClient: () => client }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => client.from(t) } }))
jest.mock('@/lib/notifications', () => ({ sendNotification: (...a: any[]) => (mockNotify as any)(...a) }))
jest.mock('@/lib/features/agentFlags', () => ({ isFeatureEnabled: async (_: string, d: boolean) => d }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: () => mockGeocode() }))
jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/v1/external-providers/route'
import { locateCity } from '@/lib/geo/slovenia'

const ELEKTRIKA = '11111111-1111-4111-8111-111111111111'
const KERAMIKA = '22222222-2222-4222-8222-222222222222'

const partner = (id: string, extra: Record<string, unknown> = {}) => ({
  id, business_name: `Partner ${id}`, ajpes_id: null, location_city: 'Ljubljana',
  profile: { location_city: 'Ljubljana', subscription_tier: 'start' },
  is_verified: true, is_available: true, is_busy: false, is_online: false, vacation_mode: false,
  avg_rating: 0, total_reviews: 0, service_radius_km: 25, max_active_leads: 3, active_lead_count: 0,
  service_areas: [], obrtnik_categories: [{ category_id: ELEKTRIKA }], ...extra,
})
const external = (number: string, extra: Record<string, unknown> = {}) => ({
  registration_number: number, business_name: `Sintetika ${number}, d.o.o.`, legal_form: 'd.o.o.', city: 'Ljubljana',
  ...locateCity('Ljubljana'), category_slugs: ['elektrika'], skd_code: '43.210', status: 'active', suppressed_at: null,
  source: 'test', source_url: 'https://example.test', checked_at: new Date().toISOString(), ...extra,
})

function setup(partners: any[], externals: any[]) {
  db = fakeSupabase({
    categories: [{ id: ELEKTRIKA, slug: 'elektrika', is_active: true }, { id: KERAMIKA, slug: 'keramika', is_active: true }],
    obrtnik_profiles: partners,
    external_providers: externals,
  })
}
async function search(categoryId = ELEKTRIKA, city = 'Ljubljana') {
  const url = `http://localhost/api/v1/external-providers?${new URLSearchParams({ categoryId, city })}`
  const response = await GET(new NextRequest(url), { params: Promise.resolve({}) })
  const body = await response.json()
  return { status: response.status, body, numbers: (body.providers ?? []).map((p: any) => p.registrationNumber) }
}

beforeEach(() => {
  process.env.EXTERNAL_PROVIDERS_ENABLED = 'true'
  brokenTable = null
  jest.clearAllMocks()
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { delete process.env.EXTERNAL_PROVIDERS_ENABLED; jest.restoreAllMocks() })

it.each([undefined, 'false', '1', 'TRUE'])('is off and reads nothing when the flag is %j', async (value) => {
  if (value === undefined) delete process.env.EXTERNAL_PROVIDERS_ENABLED
  else process.env.EXTERNAL_PROVIDERS_ENABLED = value
  setup([], [external('1000001')])
  brokenTable = 'categories'
  expect((await search()).body).toEqual({ providers: [] })
  expect(console.error).not.toHaveBeenCalled()
})

it.each([[0, 1], [1, 1], [2, 1], [3, 0], [4, 0]])('with %i partners shows %i external', async (partners, shown) => {
  setup(Array.from({ length: partners }, (_, i) => partner(`p${i}`)), [external('1000001')])
  expect((await search()).numbers).toHaveLength(shown)
})

it('counts only partners the matcher would choose', async () => {
  setup([partner('a'), partner('b'), partner('c', { is_verified: false })], [external('1000001')])
  expect((await search()).numbers).toEqual(['1000001'])
})

it.each([
  ['registration number', { ajpes_id: '1000001000' }],
  ['name', { business_name: 'SINTETIKA 1000001' }],
  ['name of an unverified craftsman', { business_name: 'Sintetika 1000001 d.o.o.', is_verified: false }],
])('hides a business that is already registered: same %s', async (_, extra) => {
  setup([partner('p', extra)], [external('1000001'), external('1000002')])
  expect((await search()).numbers).toEqual(['1000002'])
})

it.each([
  ['inactive', { status: 'inactive' }],
  ['no longer in the register', { status: 'unknown' }],
  ['not confirmed for a long time', { checked_at: '2020-01-01T00:00:00Z' }],
  ['removed on request', { suppressed_at: '2026-01-01T00:00:00Z' }],
  ['of another category', { category_slugs: ['keramika'] }],
  ['in Maribor', { city: 'Maribor', ...locateCity('Maribor') }],
])('never shows a business that is %s', async (_, extra) => {
  setup([], [external('1000001', extra)])
  expect((await search()).numbers).toEqual([])
})

it('puts the nearest first and stops at five', async () => {
  setup([], [external('1000001', { city: 'Kranj', ...locateCity('Kranj') }), ...[2, 3, 4, 5, 6].map((n) => external(`100000${n}`))])
  expect((await search()).numbers).toEqual(['1000002', '1000003', '1000004', '1000005', '1000006'])
})

it('returns public fields only and nothing that could pass for a partner', async () => {
  setup([], [external('1000001', { id: 'internal', email: 'a@b.si', phone: '041', legal_form: 'd.o.o.' })])
  expect(Object.keys((await search()).body.providers[0]).sort()).toEqual(
    ['businessName', 'checkedAt', 'city', 'distanceKm', 'registrationNumber', 'skdCode', 'source', 'sourceUrl'])
})

it('writes nothing, alerts nobody and never geocodes an unknown town', async () => {
  setup([], [external('1000001')])
  await search()
  expect((await search(ELEKTRIKA, 'Neznani Kraj')).numbers).toEqual([])
  expect(db.writes).toEqual([])
  expect(mockNotify).not.toHaveBeenCalled()
  expect(mockGeocode).not.toHaveBeenCalled()
})

it.each(['external_providers', 'obrtnik_profiles', 'categories'])('answers with an empty list and logs when %s cannot be read', async (table) => {
  setup([], [external('1000001')])
  brokenTable = table
  expect(await search()).toMatchObject({ status: 200, body: { providers: [] } })
  expect((console.error as jest.Mock).mock.calls.flat().join()).toContain('external_providers_failed')
})

it('refuses an invalid category', async () => {
  setup([], [])
  expect((await search('elektrika')).status).toBe(400)
})

it('finds the nearest business also behind more than 1000 others', async () => {
  const far = Array.from({ length: 1000 }, (_, n) => external(String(1000000 + n), { city: 'Kranj', ...locateCity('Kranj') }))
  setup([], [...far, external('9000001')])
  const { body } = await search()
  expect(body.providers[0]).toMatchObject({ registrationNumber: '9000001', distanceKm: 0 })
})
