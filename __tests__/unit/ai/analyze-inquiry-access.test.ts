/** The cached analysis is shared, so access and content must come from the database. */
const store = new Map<string, unknown>()
const executeAgent = jest.fn()
let visible: Record<string, unknown> | null

jest.mock('@/lib/ai/ai-security-middleware', () => ({ validateAIRequest: async () => ({ context: { userId: 'u1' } }) }))
jest.mock('@/lib/ai/orchestrator', () => ({ executeAgent: (...a: unknown[]) => executeAgent(...a) }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: visible, error: null }) }) }) }),
  }),
}))
// Upstash parses stored JSON when it reads it back
jest.mock('@/lib/cache/redis-client', () => ({
  executeRedisOperation: (op: (redis: unknown) => unknown) => op({
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => { store.set(key, JSON.parse(value)) },
  }),
}))

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/ai/analyze-inquiry/route'

const call = (body: object) => POST(new NextRequest('http://localhost/api/ai/analyze-inquiry', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  store.clear()
  executeAgent.mockReset().mockResolvedValue({ response: '{"summary":["ok"]}' })
  visible = { title: 'Pipa', description: 'Pušča pipa', location_city: 'Koper', urgency: 'normalno' }
})

it('refuses a request the user may not see, even when an analysis is cached', async () => {
  await call({ inquiryId: 'i1' })
  visible = null
  expect((await call({ inquiryId: 'i1' })).status).toBe(404)
  expect(executeAgent).toHaveBeenCalledTimes(1)
})

it('analyses the stored text and not the text from the browser', async () => {
  await call({ inquiryId: 'i1', title: 'podtaknjeno', description: 'podtaknjeno' })
  expect(executeAgent.mock.calls[0][0].userMessage).toContain('Pušča pipa')
  expect(executeAgent.mock.calls[0][0].userMessage).not.toContain('podtaknjeno')
})

it('does not cache a reply without an analysis', async () => {
  for (const response of ['Žal ne morem.', '{}', '{"summary":[]}']) {
    executeAgent.mockResolvedValueOnce({ response })
    expect((await (await call({ inquiryId: 'i1' })).json()).data.summary).toEqual([])
  }
  expect(store.size).toBe(0)
})

it('returns the same analysis from the cache', async () => {
  const first = await (await call({ inquiryId: 'i1' })).json()
  const second = await (await call({ inquiryId: 'i1' })).json()
  expect(second).toEqual(first)
  expect(second.data.summary).toEqual(['ok'])
  expect(executeAgent).toHaveBeenCalledTimes(1)
})
