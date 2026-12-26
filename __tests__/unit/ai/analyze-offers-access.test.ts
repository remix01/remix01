/** Only the owner of a request gets an analysis, made from the offers in the database. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

const store = new Map<string, unknown>()
const executeAgent = jest.fn()
let mockUser: string | null = 'owner'
let mockDb: ReturnType<typeof fakeSupabase>

jest.mock('@/lib/ai/ai-security-middleware', () => ({
  validateAIRequest: async () => mockUser
    ? { context: { userId: mockUser } }
    : { error: new Response('{}', { status: 401 }) },
}))
jest.mock('@/lib/ai/orchestrator', () => ({ executeAgent: (...a: unknown[]) => executeAgent(...a) }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.client.from(t) } }))
// Upstash parses stored JSON when it reads it back
jest.mock('@/lib/cache/redis-client', () => ({
  executeRedisOperation: (op: (redis: unknown) => unknown) => op({
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => { store.set(key, JSON.parse(value)) },
  }),
}))

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/ai/analyze-offers/route'

const MINE = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const MISSING = '33333333-3333-4333-8333-333333333333'
const call = async (inquiryId: string, ...offers: object[]) => {
  const res = await POST(new NextRequest('http://localhost/api/ai/analyze-offers', { method: 'POST', body: JSON.stringify({ inquiryId, offers }) }))
  return { status: res.status, body: await res.json() }
}
const prompt = () => executeAgent.mock.lastCall![0].userMessage as string

beforeEach(() => {
  store.clear()
  mockUser = 'owner'
  executeAgent.mockReset().mockResolvedValue({ response: '{"highlights":{"bestValue":"Ponudba o1"}}' })
  mockDb = fakeSupabase({
    povprasevanja: [
      { id: MINE, narocnik_id: 'owner', obrtnik_id: null },
      { id: OTHER, narocnik_id: 'someone', obrtnik_id: null },
    ],
    ponudbe: [
      { id: 'o1', povprasevanje_id: MINE, obrtnik_id: 'craft', message: 'Pridem v torek', price_estimate: 120, obrtnik: { avg_rating: 4.5 } },
      { id: 'x1', povprasevanje_id: OTHER, obrtnik_id: 'craft', message: 'Zaupno', price_estimate: 999, obrtnik: null },
    ],
  })
})

it('gives the owner an analysis', async () => {
  const { status, body } = await call(MINE, { id: 'o1' })
  expect(status).toBe(200)
  expect(body).toMatchObject({ success: true, cached: false, data: { highlights: { bestValue: 'Ponudba o1' }, redFlags: [] } })
  expect(prompt()).toContain('4.5')
})

it('rejects a visitor who is not signed in', async () => {
  mockUser = null
  expect((await call(MINE, { id: 'o1' })).status).toBe(401)
})

it.each(['stranger', 'craft'])('answers %s as if the request did not exist, even when an analysis is cached', async (user) => {
  await call(MINE, { id: 'o1' })
  mockUser = user
  const foreign = await call(MINE, { id: 'o1' })
  expect(foreign.status).toBe(404)
  expect(foreign).toEqual(await call(MISSING, { id: 'o1' }))
  expect(executeAgent).toHaveBeenCalledTimes(1)
})

it('uses the stored offers and never those of another request', async () => {
  await call(MINE, { id: 'o1', message: 'podtaknjeno', price_estimate: 1 }, { id: 'x1' })
  expect(prompt()).toContain('Pridem v torek')
  expect(prompt()).not.toMatch(/podtaknjeno|Zaupno|999/)
  expect((await call(MINE, { id: 'x1' })).status).toBe(404)
})

it('keeps the cache per user and until an offer changes', async () => {
  await call(MINE, { id: 'o1' })
  expect((await call(MINE, { id: 'o1' })).body.cached).toBe(true)
  expect([...store.keys()][0]).toContain(`:owner:${MINE}:`)
  mockDb.tables.ponudbe[0].message = 'Pridem v sredo'
  expect((await call(MINE, { id: 'o1' })).body.cached).toBe(false)
})

it('does not cache failed or invalid analyses', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  for (const response of ['Žal ne morem.', '{}', '{"highlights":{"bestValue":""}}']) {
    executeAgent.mockResolvedValueOnce({ response })
    expect((await call(MINE, { id: 'o1' })).status).toBe(502)
  }
  executeAgent.mockRejectedValueOnce(new Error('down'))
  expect((await call(MINE, { id: 'o1' })).status).toBe(500)
  expect(store.size).toBe(0)
})
