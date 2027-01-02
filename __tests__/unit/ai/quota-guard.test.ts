/** @jest-environment node */
/**
 * AI_QUOTA_GUARD_ENABLED in the routes. The Lua scripts themselves run against a real Redis in
 * scripts/verify-ai-quota.ts; here a stand-in with the same answers shows what the routes do with them.
 */
import { fakeSupabase } from '../../helpers/fakeSupabase'

const mockCreate = jest.fn()
const mockStream = jest.fn()
const mockRpc = jest.fn()
const mockRag = jest.fn()
const mockKeys = new Map<string, { n: number; ids: Set<string> }>()
let mockRedisUp = true
let mockDbUp = true
let mockUser: { id: string } | null = { id: 'ana' }
let mockDb: ReturnType<typeof fakeSupabase>

jest.mock('@/lib/cache/redis-client', () => ({
  getRedis: () => ({
    get: async () => null,
    set: async () => 'OK',
    eval: async (script: string, [key]: string[], [id, limit, known]: any[]) => {
      if (!mockRedisUp) throw new Error('Redis is down')
      const entry = mockKeys.get(key) ?? { n: 0, ids: new Set<string>() }
      mockKeys.set(key, entry)
      if (/HDEL|'ZREM'/.test(script)) return entry.ids.delete(id) ? --entry.n : 0
      if (entry.ids.has(id)) return [1, entry.n, 1000]
      if (script.includes('HGET')) entry.n = Math.max(entry.n, known)
      if (limit >= 0 && entry.n >= limit) return [0, entry.n, 1000]
      entry.ids.add(id)
      return [1, ++entry.n, 1000]
    },
    del: async (key: string) => { if (!mockRedisUp) throw new Error('redis is down'); return Number(mockKeys.delete(key)) },
  }),
}))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: (table: string) => {
      const query = mockDb.client.from(table)
      const failing = { data: null, count: null, error: { message: 'db is down' } }
      return mockDbUp
        ? Object.assign(query, { upsert: async () => ({ error: null }) })
        : Object.assign(query, { maybeSingle: async () => failing, single: async () => failing, then: (ok: any) => ok(failing) })
    },
  },
}))
// The orchestrator makes its own client
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => jest.requireMock('@/lib/supabase-admin').supabaseAdmin.from(t) }) }))
jest.mock('@/lib/admin-auth', () => ({ ...jest.requireActual('@/lib/admin-auth'), requireAdmin: async () => ({ userId: 'admin', role: 'super_admin' }) }))
jest.mock('@/lib/supabase/server', () => ({ createAdminClient: () => jest.requireMock('@/lib/supabase-admin').supabaseAdmin, createClient: async () => ({ auth: { getUser: async () => ({ data: { user: mockUser }, error: null }) }, from: (t: string) => mockDb.client.from(t) }) }))
jest.mock('@anthropic-ai/sdk', () => {
  const real = jest.requireActual('@anthropic-ai/sdk')
  return { __esModule: true, default: class { static APIError = real.default.APIError; messages = { create: mockCreate } } }
})
jest.mock('@ai-sdk/openai', () => ({ openai: (id: string) => id }))
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: (id: string) => id }))
jest.mock('ai', () => ({ streamText: (o: unknown) => { mockStream(o); return { toTextStreamResponse: () => new Response('ok') } } }))
jest.mock('@/lib/ai/rag', () => ({ ...jest.requireActual('@/lib/ai/rag'), buildRAGContext: (...args: unknown[]) => mockRag(...args), formatRAGContextForPrompt: () => '' }))
const mockSaved = jest.fn()
jest.mock('@/lib/ai/semantic-cache', () => ({ getSemanticCachedResponse: (...args: unknown[]) => mockSaved(...args), setSemanticCachedResponse: async () => {} }))
jest.mock('@/lib/ai/ai-guard', () => ({ ...jest.requireActual('@/lib/ai/ai-guard'), isAIAvailable: () => true }))
jest.mock('@/lib/dal/categories', () => ({ getActiveCategoriesPublic: async () => [{ slug: 'vodovodna-dela', name: 'Vodovodna dela' }] }))
jest.mock('@/lib/dal/obrtniki', () => ({ listVerifiedObrtniki: async () => [] }))

jest.mock('@/lib/env', () => { const real = jest.requireActual('@/lib/env'); return { ...real, env: { ...real.env, ANTHROPIC_API_KEY: 'x' } } })
// These two start timers that keep the process open
jest.mock('@/lib/observability/alerting', () => ({ anomalyDetector: { checkDailyCostThreshold: () => {}, record: () => {} } }))
jest.mock('@/lib/ai/tools', () => ({ executeTool: jest.fn(), getToolsForAgent: () => [] }))

import { NextRequest } from 'next/server'
import { POST as agentChat } from '@/app/api/agent/chat/route'
import { POST as taskDescription } from '@/app/api/agent/task-description/route'
import { POST as materials } from '@/app/api/agent/materials/route'
import { POST as offerComparison } from '@/app/api/agent/offer-comparison/route'
import { POST as quote } from '@/app/api/agent/quote-generator/route'
import { messageWindowEnd } from '@/lib/agents/route-access-policy'
import { POST as resetUsage } from '@/app/api/admin/monetization/reset-ai-usage/route'
import { POST as aiChat } from '@/app/api/ai/chat/route'
import { POST as analyzeImage } from '@/app/api/ai/analyze-image/route'
import { POST as photoDiagnosis } from '@/app/api/agent/video-diagnosis/route'
import { POST as sandbox } from '@/app/api/sandbox/chat/route'
import { POST as concierge } from '@/app/api/v1/concierge/route'
import { claimAgentCall } from '@/lib/ai/orchestrator'
import { ConciergeReplySchema } from '@/lib/ai/structured-output'

const { APIError, APIConnectionTimeoutError } = jest.requireActual('@anthropic-ai/sdk').default
const providerSays = (status: number) => APIError.generate(status, undefined, 'no', new Headers())

let messages = 0
const post = (route: any, body: object, headers: Record<string, string> = {}): Promise<Response> =>
  route(new NextRequest('http://localhost/x', { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.7', ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({}) })
const chat = () => post(agentChat, { message: `vprašanje ${messages++}` })
const question = () => post(concierge, { message: `Pušča cev ${messages++}`, language: 'sl' })
const statuses = async (requests: Array<Promise<Response>>) => (await Promise.all(requests)).map((r) => r.status).sort()
const count = (prefix: string) => [...mockKeys].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v.n)

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
  process.env.AI_QUOTA_GUARD_ENABLED = 'true'
  process.env.AI_SANDBOX_ENABLED = 'true'
  process.env.ANTHROPIC_API_KEY = 'x'
  mockKeys.clear()
  mockRedisUp = mockDbUp = true
  mockUser = { id: 'ana' }
  mockDb = fakeSupabase({
    profiles: [{ id: 'ana', subscription_tier: 'start', ai_messages_used_today: 19, ai_messages_reset_at: new Date().toISOString() }],
    ai_usage_logs: Array.from({ length: 19 }, () => ({ user_id: 'ana', agent_type: 'support_agent', created_at: new Date().toISOString() })),
  })
  mockCreate.mockReset().mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    return { content: [{ type: 'text', text: 'odgovor' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }
  })
  mockStream.mockReset()
  mockSaved.mockReset().mockResolvedValue({ hit: false, response: null })
  mockRag.mockReset().mockResolvedValue({})
  mockRpc.mockReset().mockResolvedValue({ data: true, error: null })
})
afterEach(() => { for (const flag of ['AI_QUOTA_GUARD_ENABLED', 'AI_SEMANTIC_CACHE_ENABLED', 'AI_SANDBOX_ENABLED', 'AI_RAG_ENABLED']) delete process.env[flag]; jest.restoreAllMocks() })

it('lets one of five parallel messages have the last place of the day', async () => {
  expect(await statuses(Array.from({ length: 5 }, chat))).toEqual([200, 429, 429, 429, 429])
  expect(mockCreate).toHaveBeenCalledTimes(1)
  // The database trigger adds the one, from the row in ai_usage_logs
  expect(mockDb.writes.filter(({ payload }) => 'ai_messages_used_today' in payload)).toEqual([])
})

it.each(['true', 'false'])('counts one question once (guard on: %s)', async (flag) => {
  process.env.AI_QUOTA_GUARD_ENABLED = flag
  mockDb.tables.profiles[0].ai_messages_used_today = 3
  mockDb.tables.ai_usage_logs.length = 0
  expect((await chat()).status).toBe(200)
  // The database trigger adds one message, the tokens and the cost for every row; the route adds nothing itself.
  // The row is there before the answer leaves: a function that has answered may be stopped.
  expect(mockDb.tables.ai_usage_logs).toHaveLength(1)
  expect(mockDb.tables.ai_usage_logs[0]).toMatchObject({ user_id: 'ana', tokens_input: 10, tokens_output: 10 })
  expect(mockDb.writes.filter(({ table }) => table === 'profiles')).toEqual([])
})

it('does the same for the quota that is counted in ai_usage_logs', async () => {
  const ask = () => post(aiChat, { message: `vprašanje ${messages++}`, useRAG: false, useTools: false })
  expect(await statuses(Array.from({ length: 5 }, ask))).toEqual([200, 429, 429, 429, 429])
  expect(mockCreate).toHaveBeenCalledTimes(1)
})

it('a similar saved answer keeps its place, because finding it paid for an embedding', async () => {
  process.env.AI_SEMANTIC_CACHE_ENABLED = 'true'
  mockSaved.mockResolvedValue({ hit: true, response: 'shranjen odgovor' })
  const ask = () => post(aiChat, { message: 'isto vprašanje', useRAG: false, useTools: false })
  expect((await ask()).status).toBe(200)
  mockKeys.clear() // Redis loses its data; the row in the database still counts it
  expect((await ask()).status).toBe(429)
  expect(mockCreate).not.toHaveBeenCalled()
})

it.each([
  ['a window from noon ends with the nightly reset', '2026-12-29T12:00:00Z', '2026-12-29T18:00:00Z', '2026-12-30T00:00:00Z'],
  ['a window that the nightly job did not reset ends after 24 hours', '2026-12-29T12:00:00Z', '2026-12-30T09:00:00Z', '2026-12-30T12:00:00Z'],
  ['an old window starts again and ends at midnight', '2026-12-01T12:00:00Z', '2026-12-30T09:00:00Z', '2026-12-31T00:00:00Z'],
  ['so does a profile without a window', null, '2026-12-30T09:00:00Z', '2026-12-31T00:00:00Z'],
])('%s', (_name, resetAt, now, end) => {
  expect(new Date(messageWindowEnd(resetAt, Date.parse(now)))).toEqual(new Date(end))
})

it('when Redis ends the window before the database does, the used messages stay used', async () => {
  expect(await statuses([chat(), chat()])).toEqual([200, 429])
  mockDb.tables.profiles[0].ai_messages_used_today = 20 // the trigger
  mockKeys.clear()
  expect((await chat()).status).toBe(429)
})

it('an admin reset gives the user the whole quota back, or says that it failed', async () => {
  expect(await statuses([chat(), chat()])).toEqual([200, 429])
  const reset = () => post(resetUsage, { userId: 'ana' })
  mockRedisUp = false
  expect((await (await reset()).json()).ok).toBe(false)
  mockRedisUp = true
  expect((await reset()).status).toBe(200)
  expect((await chat()).status).toBe(200)
})

it.each([
  ['nothing was paid', false, 0],
  ['an embedding was paid', true, 1],
])('a question that the model refuses, when %s, uses its place: %s', async (_name, paid, used) => {
  process.env.AI_RAG_ENABLED = 'true'
  const spend = (onSpend?: () => void) => { if (paid) onSpend?.() }
  mockRag.mockImplementationOnce(async (_query, options) => { spend(options.onSpend); throw new Error('no context') })
  mockCreate.mockRejectedValueOnce(providerSays(400))
  await post(aiChat, { message: `zavrnjeno ${messages++}`, useTools: true })
  expect(mockRag).toHaveBeenCalledTimes(1)
  const places = Array.from(mockKeys).filter(([key]) => key.startsWith('aiq:'))
  expect(places.reduce((n, [, { ids }]) => n + ids.size, 0)).toBe(used)
})

it('image analyses stay counted when Redis loses its data', async () => {
  Object.assign(mockDb.tables.profiles[0], { subscription_tier: 'pro', ai_messages_used_today: 0 })
  process.env.FEATURE_VIDEO_DIAGNOSIS = '1'
  const file = new File(['x'], 'cev.png', { type: 'image/png' })
  const form = () => { const f = new FormData(); f.append('file', file); return f }
  const photo = () => (photoDiagnosis as any)(new NextRequest('http://localhost/x', { method: 'POST', body: form() }))
  const image = () => post(analyzeImage, { imageUrl: 'https://example.com/cev.png' })
  try {
    for (const [i, send] of [photo, image].entries()) {
      expect((await send()).status).toBe(200)
      expect(mockDb.tables.ai_usage_logs.filter((r: any) => r.agent_type === 'support_agent')).toHaveLength(20 + i)
      mockDb.tables.ai_usage_logs.forEach((r: any) => { r.created_at ??= new Date().toISOString() }) // the column default
      mockKeys.clear()
    }
    expect((await photo()).status).toBe(200)
    expect(count('aiq:agent:')).toEqual([22])
  } finally {
    delete process.env.FEATURE_VIDEO_DIAGNOSIS
  }
})

it('keeps the old behaviour while the flag is off: no script runs', async () => {
  delete process.env.AI_QUOTA_GUARD_ENABLED
  mockKeys.clear()
  expect((await chat()).status).toBe(200)
  expect(mockKeys.size).toBe(0)
})

describe('without a confirmed quota there is no AI call', () => {
  const routes: Array<[string, () => Promise<Response>]> = [
    ['agent/chat', chat],
    ['ai/chat', () => post(aiChat, { message: 'x' })],
    ['task-description', () => post(taskDescription, { keywords: 'pipa' })],
    ['sandbox', () => post(sandbox, { messages: [{ role: 'user', content: 'x' }] })],
    ['v1/concierge', question],
  ]
  it.each(routes)('%s answers 503 when Redis is down', async (_name, call) => {
    mockRedisUp = false
    const res = await call()
    expect(res.status).toBe(503)
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockStream).not.toHaveBeenCalled()
  })

  it.each([routes[0], routes[1], routes[4]])('%s answers 503 when the plan or usage cannot be read', async (_name, call) => {
    mockDbUp = false
    expect((await call()).status).toBe(503)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('a guest gets 503 with a usable reply, also when the budget cannot be reached', async () => {
    mockUser = null
    mockRedisUp = false
    const res = await question()
    expect(res.status).toBe(503)
    expect(ConciergeReplySchema.safeParse((await res.json()).data).success).toBe(true)

    mockRedisUp = true
    mockRpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    expect((await question()).status).toBe(503)
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

it.each([['offer-comparison', offerComparison], ['materials', materials], ['quote-generator', quote]])(
  '%s pays for no embedding before it has a place', async (_name, route) => {
    const request = '11111111-1111-4111-8111-111111111111'
    const flags = { ...process.env }
    process.env.FEATURE_AI_MATERIALS_AGENT = '1'
    Object.assign(mockDb.tables, {
      obrtnik_profiles: [{ id: 'ana', subscription_tier: 'pro' }],
      povprasevanja: [{ id: request, narocnik_id: 'ana', obrtnik_id: 'ana', title: 'Cev' }],
      ponudbe: ['a', 'b'].map((id) => ({ id, povprasevanje_id: request, status: 'poslana' })),
    })
    const send = () => post(route, { povprasevanje_id: request, povprasevanjeId: request, work_description: 'Cev' })
    mockRedisUp = false
    expect((await send()).status).toBe(503)
    expect(mockRag).not.toHaveBeenCalled()
    mockRedisUp = true
    expect((await send()).status).toBe(200)
    expect(mockRag).toHaveBeenCalledTimes(1)
    process.env = flags
  })

describe('a place is given back only when the call certainly cost nothing', () => {
  it.each([[400, 19], [500, 20], [529, 20]])('provider error %i leaves the count at %i', async (status, used) => {
    mockCreate.mockRejectedValue(providerSays(status))
    await chat()
    expect(count('aiq:messages:')).toEqual([used])
  })
  it('a timeout keeps the place', async () => {
    mockCreate.mockRejectedValue(new APIConnectionTimeoutError())
    await chat()
    expect(count('aiq:messages:')).toEqual([20])
  })
  it('a guest call with a server error or a timeout is settled at its full reserved attempt', async () => {
    mockUser = null
    for (const error of [providerSays(500), new APIConnectionTimeoutError(), providerSays(529)]) {
      mockCreate.mockRejectedValueOnce(error)
      await question()
    }
    const costs = mockRpc.mock.calls.filter(([fn]) => fn === 'settle_guest_budget').map(([, args]) => args.p_actual_cost)
    expect(costs[0]).toBeGreaterThan(0)
    expect(costs[1]).toBeGreaterThan(0)
    expect(costs[2]).toBe(0) // refused for overload before it ran
  })
})

it('counts one question once, whoever answers it in the end', async () => {
  mockDb.tables.ai_usage_logs = []
  await claimAgentCall('ana', 'support_agent', 'q1')
  await claimAgentCall('ana', 'support_agent', 'q1')
  expect(count('aiq:agent:')).toEqual([1])
  await claimAgentCall('ana', 'support_agent', 'q2')
  expect(count('aiq:agent:')).toEqual([2])
})

it('keeps IP addresses and texts out of the keys, and ignores a user id from a header', async () => {
  mockUser = null
  await question()
  await post(agentChat, { message: 'skrivnost' }, { 'x-user-id': 'somebody' })
  expect([...mockKeys.keys()].join(' ')).not.toMatch(/203\.0\.113|cev|skrivnost|somebody/)
})

/** Every file that calls a paid provider. A new one must take a place in a quota, or be added here on purpose. */
it('has no unknown file that calls a paid provider', () => {
  const { execFileSync } = require('child_process')
  const found: string[] = execFileSync('git', ['grep', '-lE', '--untracked',
    'messages\\.(create|stream)\\(|streamText\\(|generateText\\(|new ChatOpenAI|https://(api\\.openai|generativelanguage|api\\.perplexity|api\\.voyageai)', '--', 'app', 'lib'],
    { encoding: 'utf8' }).trim().split('\n').filter((f: string) => /\.tsx?$/.test(f))
  const guarded = found.filter((f) => /claim(AgentCall|DailyMessage|EndpointCall)\(|withinDailyAILimit\(/.test(require('fs').readFileSync(f, 'utf8')))
  expect(found.filter((f) => !guarded.includes(f)).sort()).toEqual([
    // see docs/AI_QUOTAS.md
    'app/api/admin/test-anthropic/route.ts',
    'lib/agents/code-change/claudePlanner.ts',
    'lib/agents/orchestrator-agent/OrchestratorAgent.ts',
    'lib/agents/orchestrator-agent/intentRouter.ts',
    'lib/ai/budget.ts', // passes the calls of the others on
    'lib/ai/langsmith.ts',
    'lib/ai/lead-evaluator.ts',
    'lib/ai/patterns/dynamic-spawn.ts',
    'lib/ai/providers.ts',
    'lib/ai/rag.ts',
    'lib/ai/structured-output.ts',
    'lib/ai/super-agent.ts',
    'lib/jobs/workers/agentSchedulePropose.ts',
    'lib/jobs/workers/agentVideoAnalyze.ts',
    'lib/llm/router.ts', // the second attempt of a call that has its place already
    'lib/seo/ai-generator.ts',
  ])
})
