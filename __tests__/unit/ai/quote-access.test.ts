/** @jest-environment node */
import { fakeSupabase } from '../../helpers/fakeSupabase'

/** Two customers and two craftsmen. The user's client applies the production SELECT policies. */
const ID = (n: number) => `${n}1111111-1111-4111-8111-111111111111`
const OPEN = ID(1)
const TO_BOR = ID(2)
const TO_ANA = ID(3)
const WON_BY_ANA = ID(4)
const SECRET = 'koda sefa 4711'

const mockCreate = jest.fn()
const mockRag = jest.fn()
const mockAdminReads: string[] = []
let mockUser: string | null
let mockDb: ReturnType<typeof fakeSupabase>

jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { messages = { create: mockCreate } } }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: mockUser && { id: mockUser } } }) },
    from: (table: string) => {
      const role = mockDb.tables.profiles.find((p) => p.id === mockUser)?.role
      const visible = mockDb.tables[table].filter((r) =>
        r.narocnik_id === mockUser || r.obrtnik_id === mockUser || (r.status === 'odprto' && role === 'obrtnik') || role === 'admin')
      return fakeSupabase({ [table]: visible }).client.from(table)
    },
  }),
}))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: (t: string) => (mockAdminReads.push(t), mockDb.client.from(t)),
    rpc: () => Promise.resolve({ error: null }),
  },
}))
jest.mock('@/lib/ai/rag', () => ({ buildRAGContext: (...a: unknown[]) => mockRag(...a), formatRAGContextForPrompt: () => '' }))
jest.mock('@/lib/rate-limit/limiters', () => ({ checkAIRateLimit: async () => null }))
jest.mock('@/lib/ai/telemetry', () => ({ emitAITelemetry: async () => {} }))

import { POST as quote } from '@/app/api/agent/quote-generator/route'
import { POST as materials } from '@/app/api/agent/materials/route'
import { assertOwnership } from '@/lib/agent/permissions/ownership'
import { checkPermission } from '@/lib/agent/permissions'

const call = (route: any, povprasevanje_id?: unknown) =>
  route({ json: async () => ({ povprasevanje_id, work_description: 'Menjava pipe' }) })

beforeEach(() => {
  jest.resetAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  process.env.FEATURE_AI_MATERIALS_AGENT = '1'
  mockAdminReads.length = 0
  mockUser = 'ana'
  const person = (id: string, role: string) => ({ id, role, ai_messages_used_today: 0, ai_messages_reset_at: new Date().toISOString() })
  const request = (id: string, narocnik_id: string, status: string, obrtnik_id: string | null = null) =>
    ({ id, narocnik_id, obrtnik_id, status, title: 'Kopalnica', description: SECRET })
  mockDb = fakeSupabase({
    profiles: [person('ana', 'obrtnik'), person('bor', 'obrtnik'), person('cene', 'narocnik'), person('dana', 'narocnik'), person('sef', 'admin')],
    obrtnik_profiles: ['ana', 'bor', 'sef'].map((id) => ({ id, subscription_tier: 'pro' })),
    povprasevanja: [
      request(OPEN, 'cene', 'odprto'),
      request(TO_BOR, 'cene', 'dodeljeno', 'bor'),
      request(TO_ANA, 'dana', 'dodeljeno', 'ana'),
      request(WON_BY_ANA, 'dana', 'v_teku', 'ana'),
    ],
    ponudbe: [
      { id: 'of-ana', obrtnik_id: 'ana', povprasevanje_id: OPEN, price_estimate: 100 },
      { id: 'of-bor', obrtnik_id: 'bor', povprasevanje_id: OPEN, price_estimate: 200 },
    ],
  })
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'osnutek' }], usage: { input_tokens: 1, output_tokens: 1 } })
})

const expectNothingHappened = () => {
  expect(mockAdminReads).not.toContain('povprasevanja')
  expect(mockRag).not.toHaveBeenCalled()
  expect(mockCreate).not.toHaveBeenCalled()
  expect(mockDb.writes).toEqual([])
}

describe.each([['quote-generator', quote, 'agent_quote_drafts'], ['materials', materials, 'agent_material_lists']])('%s', (_name, route, table) => {
  it.each([['open to all', OPEN], ['sent to this craftsman', TO_ANA], ['being done by this craftsman', WON_BY_ANA]])('works for a request %s', async (_case, id) => {
    expect((await call(route, id)).status).toBe(200)
    expect(mockDb.tables[table]).toEqual([expect.objectContaining({ obrtnik_id: 'ana', povprasevanje_id: id })])
    expect(mockAdminReads).not.toContain('povprasevanja')
  })

  it.each([['of another craftsman', TO_BOR], ['that does not exist', ID(9)], ['that is not an id', "x' or 1=1"], ['given as an object', { neq: '' }]])(
    'refuses a request %s before quota, search, model and writing', async (_case, id) => {
      const response = await call(route, id)
      expect(response.status).toBe(404)
      expect(JSON.stringify(await response.json())).not.toContain(SECRET)
      expectNothingHappened()
    })

  it('refuses the other craftsman the request that the first one won', async () => {
    mockUser = 'bor'
    expect((await call(route, WON_BY_ANA)).status).toBe(404)
    expectNothingHappened()
  })

  it.each([['guest', null, 401], ['customer', 'cene', 404]])('refuses a %s', async (_role, user, status) => {
    mockUser = user
    expect((await call(route, OPEN)).status).toBe(status)
    expectNothingHappened()
  })

  it('does not let the admin role open the private request of others', async () => {
    mockUser = 'sef'
    expect((await call(route, TO_BOR)).status).toBe(404)
    expectNothingHappened()
  })
})

it('a quote without a request is a bad request; materials work without one', async () => {
  expect((await call(quote)).status).toBe(400)
  expectNothingHappened()
  expect((await call(materials)).status).toBe(200)
})

describe('ownership of an offer', () => {
  it.each([['its craftsman', 'ana', 'partner'], ['the customer who asked', 'cene', 'user'], ['an admin', 'sef', 'admin']] as const)(
    'allows %s', async (_who, user, role) => {
      await expect(assertOwnership('offer', 'of-ana', user, role)).resolves.toBeUndefined()
    })

  it.each([['a competitor', 'bor', 'partner'], ['another customer', 'dana', 'user'], ['a craftsman without offers', 'sef', 'partner']] as const)(
    'refuses %s', async (_who, user, role) => {
      await expect(assertOwnership('offer', 'of-ana', user, role)).rejects.toMatchObject({ code: 403 })
    })

  it('refuses an offer that does not exist', async () => {
    await expect(assertOwnership('offer', 'nope', 'ana', 'partner')).rejects.toMatchObject({ code: 403 })
  })

  const check = (user: string, role: any, params: any, tool = 'offer.get') => checkPermission(tool, params, { user: { id: user, role } })

  it('the permission check agrees', async () => {
    expect((await check('ana', 'partner', { offerId: 'of-ana' })).allowed).toBe(true)
    expect((await check('bor', 'partner', { offerId: 'of-ana' })).allowed).toBe(false)
  })

  it.each(['offer.get', 'offer.accept', 'offer.reject', 'inquiry.get', 'escrow.release'])('%s without an id is refused', async (tool) => {
    for (const params of [{}, { offerId: '' }, undefined]) expect((await check('ana', 'partner', params, tool)).code).toBe(403)
  })
})
