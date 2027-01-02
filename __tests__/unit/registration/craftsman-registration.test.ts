/** What a craftsman enters at sign-up must reach the profile, and through it matching. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
let failingTable: string | null
let failure: { message: string; code?: string }
const signUp = jest.fn()
const deleteUser = jest.fn(async (..._a: any[]) => ({ error: null }))
const transition = jest.fn(async (..._a: any[]) => ({}))

const from = (table: string) => {
  const query = db.client.from(table)
  if (table !== failingTable) return query
  const failed = { data: null, error: failure }
  return { ...query, insert: async () => failed }
}

jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (t: string) => from(t), auth: { admin: { deleteUser: (...a: any[]) => deleteUser(...a) } } },
}))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { signUp: (...a: any[]) => signUp(...a) } }),
  createAdminClient: () => db.client,
}))
jest.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://example.com' } }))
jest.mock('@/lib/rate-limit/with-rate-limit', () => ({ withRateLimit: (_l: unknown, handler: unknown) => handler }))
jest.mock('@/lib/rate-limit/limiters', () => ({ authLimiter: {} }))
jest.mock('@/lib/referral/referralService', () => ({ ensureReferralCode: jest.fn(), processReferralCode: jest.fn() }))
jest.mock('@/lib/resend', () => ({ getResendClient: () => null, getDefaultFrom: jest.fn(), resolveEmailRecipients: jest.fn() }))
jest.mock('@/lib/email/security', () => ({
  ...jest.requireActual('@/lib/email/security'),
  checkEmailRateLimit: async () => ({ allowed: true }),
}))
jest.mock('@/lib/email/email-logs', () => ({ writeEmailLog: jest.fn() }))
jest.mock('@/lib/onboarding/state-machine', () => ({ transitionOnboardingState: (...a: any[]) => transition(...a) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn() }))
jest.mock('@/lib/features/agentFlags', () => ({ isFeatureEnabled: async (_: string, d: boolean) => d }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: async () => null }))

import { POST } from '@/app/api/registracija-mojster/route'
import { findCraftsmen } from '@/lib/agents/matching/smartMatchingAgent'

const FORM = {
  firstName: 'Test', lastName: 'Mojster', email: 'mojster@example.com', phone: '+386 40 000 000',
  password: 'geslo-12345', companyName: 'Izmišljeno d.o.o.', taxNumber: 'SI00000000',
  specialization: 'Elektrika', locationCity: 'Kranj', workArea: 'Koper, Izola', planSelected: 'start',
}
const register = (changes: Record<string, unknown> = {}) =>
  (POST as any)({ json: async () => ({ ...FORM, ...changes }), headers: new Headers() }) as Promise<Response>

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  failingTable = null
  failure = { message: 'baza ni dosegljiva' }
  signUp.mockImplementation(async ({ options }) => ({ data: { user: { id: 'm1', identities: [{}], user_metadata: options.data } }, error: null }))
  db = fakeSupabase({
    categories: [
      { id: 'c-elektrika', slug: 'elektrika', name: 'Elektrika', is_active: true },
      { id: 'c-ogrevanje', slug: 'ogrevanje-klima', name: 'Ogrevanje in klimatizacija', is_active: true },
      { id: 'c-vse', slug: 'vzdrzevanje-popravila', name: 'Vzdrževanje & popravila', is_active: true },
      { id: 'c-staro', slug: 'staro', name: 'Staro', is_active: false },
    ],
    profiles: [{ id: 'm1', role: null, email: FORM.email }],
  })
})
afterEach(() => jest.restoreAllMocks())

const categories = () => (db.tables.obrtnik_categories ?? []).map((row) => row.category_id)
const areas = () => (db.tables.service_areas ?? []).map((row) => row.city)

describe('POST /api/registracija-mojster', () => {
  it('saves category, places, phone, name and role', async () => {
    const response = await register()
    expect(response.status).toBe(201)
    expect((await response.json()).data).toEqual({ userId: 'm1' })
    expect(categories()).toEqual(['c-elektrika'])
    expect(db.tables.service_areas).toEqual([
      expect.objectContaining({ obrtnik_id: 'm1', city: 'Koper', radius_km: 25, is_active: true }),
      expect.objectContaining({ obrtnik_id: 'm1', city: 'Izola', radius_km: 25, is_active: true }),
    ])
    expect(db.tables.profiles[0]).toMatchObject({
      role: 'obrtnik', full_name: 'Test Mojster', phone: '+386 40 000 000', location_city: 'Kranj',
    })
    expect(transition).toHaveBeenCalledWith('m1')
  })

  it('leaves the craftsman unverified on the free plan, even when PRO was chosen', async () => {
    await register({ planSelected: 'pro', is_verified: true })
    expect(db.tables.obrtnik_profiles[0]).toMatchObject({
      is_verified: false, verification_status: 'pending', subscription_tier: 'start',
    })
  })

  it('keeps an activity without its own category as text and guesses no category', async () => {
    await register({ specialization: 'Mizarstvo & kovinarstvo' })
    expect(categories()).toEqual([])
    expect(db.tables.obrtnik_profiles[0].tagline).toBe('Mizarstvo & kovinarstvo')
  })

  it('does not assign a category that is switched off', async () => {
    await register({ specialization: 'Staro' })
    expect(categories()).toEqual([])
  })

  it('follows a category that was merged into another', async () => {
    await register({ specialization: 'Klimatizacija' })
    expect(categories()).toEqual(['c-ogrevanje'])
  })

  it('still accepts a form without the town and does not make one up', async () => {
    expect((await register({ locationCity: undefined })).status).toBe(201)
    expect(db.tables.profiles[0].location_city).toBeUndefined()
    expect(areas()).toEqual(['Koper', 'Izola'])
  })

  it('stores the whole country as a radius around the town', async () => {
    await register({ workArea: 'Cela Slovenija' })
    expect(areas()).toEqual([])
    expect(db.tables.obrtnik_profiles[0].service_radius_km).toBe(200)
  })

  it.each(['obrtnik_profiles', 'obrtnik_categories', 'service_areas'])(
    'removes the account when %s cannot be saved, so the craftsman can try again', async (table) => {
      failingTable = table
      expect((await register()).status).toBe(500)
      expect(deleteUser).toHaveBeenCalledWith('m1')
      // The change of role sends the welcome e-mail
      expect(db.tables.profiles[0].role).toBeNull()
    })

  it.each(['obrtnik', 'narocnik'])('leaves an unconfirmed account of a %s alone when sign-up is repeated', async (role) => {
    db.tables.profiles[0].role = role
    const response = await register({ specialization: 'Klimatizacija' })
    expect(response.status).toBe(409)
    expect(db.writes).toEqual([])
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('does not remove the account when the form is sent twice at once', async () => {
    failingTable = 'obrtnik_profiles'
    failure = { code: '23505', message: 'duplicate key' }
    expect((await register()).status).toBe(409)
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('writes nothing for an address that is already taken', async () => {
    signUp.mockResolvedValue({ data: { user: { id: 'izmisljen', identities: [] } }, error: null })
    expect((await register()).status).toBe(409)
    expect(db.writes).toEqual([])
    expect(deleteUser).not.toHaveBeenCalled()
  })
})

describe('matching after registration', () => {
  // The embedded rows PostgREST returns for the matching query
  function verifyAndEmbed(isVerified: boolean) {
    const row = db.tables.obrtnik_profiles[0]
    Object.assign(row, {
      is_available: true, is_busy: false, vacation_mode: false, is_verified: isVerified,
      profile: { location_city: db.tables.profiles[0].location_city },
      service_areas: db.tables.service_areas, obrtnik_categories: db.tables.obrtnik_categories,
    })
  }
  const found = async (city: string, categoryId = 'c-elektrika') =>
    (await findCraftsmen({ categoryId, city })).map((match) => match.partnerId)

  it('finds a verified craftsman in the town and in the areas from the form', async () => {
    await register()
    verifyAndEmbed(true)
    expect(await found('Kranj')).toEqual(['m1'])
    expect(await found('Piran')).toEqual(['m1'])
    expect(await found('Maribor')).toEqual([])
    expect(await found('Kranj', 'c-ogrevanje')).toEqual([])
  })

  it('does not offer the craftsman before verification', async () => {
    await register()
    verifyAndEmbed(false)
    expect(await found('Kranj')).toEqual([])
  })
})
