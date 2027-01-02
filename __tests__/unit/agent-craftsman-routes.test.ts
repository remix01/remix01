/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockCreate = jest.fn()
const mockRag = jest.fn()
const mockRpc = jest.fn()
let mockDb: ReturnType<typeof fakeSupabase>
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { messages = { create: mockCreate } } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: 'craft' } } }) },
  from: (t: string) => mockDb.client.from(t),
}) }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (t: string) => mockDb.client.from(t), rpc: (...a: unknown[]) => mockRpc(...a) },
}))
jest.mock('@/lib/ai/rag', () => ({ buildRAGContext: (...a: unknown[]) => mockRag(...a), formatRAGContextForPrompt: () => '' }))
jest.mock('@/lib/rate-limit/limiters', () => ({ checkAIRateLimit: async () => null }))
jest.mock('@/lib/ai/telemetry', () => ({ emitAITelemetry: async () => {} }))

import { POST as quote } from '@/app/api/agent/quote-generator/route'
import { POST as materials } from '@/app/api/agent/materials/route'
import { POST as summary } from '@/app/api/agent/job-summary/route'

const REQUEST = '11111111-1111-4111-8111-111111111111'
const call = (route: any, body = {}) => route({ json: async () => ({ povprasevanje_id: REQUEST, work_description: 'x', ...body }) })

beforeEach(() => {
  jest.resetAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  process.env.FEATURE_AI_MATERIALS_AGENT = process.env.FEATURE_JOB_SUMMARY_AI = '1'
  mockDb = fakeSupabase({
    profiles: [{ id: 'craft', ai_messages_used_today: 0, ai_messages_reset_at: new Date().toISOString() }],
    obrtnik_profiles: [{ id: 'craft', subscription_tier: 'pro' }],
    povprasevanja: [{ id: REQUEST, narocnik_id: 'customer', obrtnik_id: 'craft', title: 'Kopalnica' }],
    ponudbe: [{ id: 'theirs', obrtnik_id: 'competitor', povprasevanje_id: REQUEST, price_estimate: 4321 }],
  })
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'osnutek' }], usage: { input_tokens: 1, output_tokens: 1 } })
  // Like the real client: a query can be awaited but has no .catch()
  mockRpc.mockReturnValue({ then: (ok: any) => ok({ error: { message: 'down' } }) })
})

it.each([['quote', quote, 'agent_quote_drafts'], ['materials', materials, 'agent_material_lists'], ['summary', summary, 'agent_job_reports']])(
  '%s returns the paid answer even when the cost summary fails', async (_name, route, table) => {
    expect((await call(route)).status).toBe(200)
    expect(mockRpc).toHaveBeenCalledTimes(1)
    expect(mockDb.tables[table as string]).toHaveLength(1)
  })

it('never gives a craftsman the offers of competitors', async () => {
  await call(quote)
  await call(materials)
  expect(mockRag).toHaveBeenCalledTimes(2)
  for (const [, options] of mockRag.mock.calls) expect(options.includeOffers).toBe(false)
  await call(summary, { ponudba_id: 'theirs' })
  expect(JSON.stringify(mockCreate.mock.lastCall)).not.toContain('4321')
})

it('writes no report about a request the craftsman has nothing to do with', async () => {
  mockDb.tables.povprasevanja[0].obrtnik_id = null
  expect((await call(summary)).status).toBe(404)
  expect(mockCreate).not.toHaveBeenCalled()
})
