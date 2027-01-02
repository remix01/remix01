/** Trace, evidence and LLM pool in /api/v1/concierge, the route the widget calls. Only the models and stores are mocked. */
const getUser = jest.fn()
const create = jest.fn()
const chat = jest.fn()
const masters = jest.fn()
const events: any[] = []
const usage: any[] = []
let traceDown = false

jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => ({
      insert: (row: any) => {
        if (table !== 'exploration_events') { usage.push(row); return Promise.resolve({ error: null }) }
        return { abortSignal: async () => { if (traceDown) throw new Error('down'); events.push(row); return { error: null } } }
      },
      upsert: async () => ({ error: null }),
      select: () => ({ eq: (_: string, id: string) => ({ order: async () => ({ data: events.filter((e) => e.request_id === id), error: null }) }) }),
    }),
  },
}))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
jest.mock('@/lib/ai-cache', () => ({ buildCacheKey: (k: string) => k, getCachedResponse: async () => null, setCachedResponse: async () => {} }))
jest.mock('@/lib/dal/categories', () => ({ getActiveCategoriesPublic: async () => [{ slug: 'vodovodna-dela', name: 'Vodovodna dela' }] }))
jest.mock('@/lib/dal/obrtniki', () => ({ listVerifiedObrtniki: () => masters() }))
jest.mock('@/lib/ai/ai-guard', () => ({ ...jest.requireActual('@/lib/ai/ai-guard'), isAIAvailable: () => process.env.TEST_CIRCUIT_OPEN !== 'true' }))
jest.mock('@/lib/ai/provider-pool', () => ({ getAnthropicClient: () => ({ messages: { create } }) }))
jest.mock('@/lib/ai/providers', () => ({ ...jest.requireActual('@/lib/ai/providers'), chat: (...args: unknown[]) => chat(...args) }))
jest.mock('@/lib/env', () => ({ ...jest.requireActual('@/lib/env'), hasAnthropicAI: () => process.env.TEST_POOL_HAS_CLAUDE === 'true', hasOpenAI: () => true, hasGemini: () => true }))
jest.mock('@/lib/ai/orchestrator', () => ({
  assertAgentAllowed: jest.fn(), AgentAccessError: class extends Error {}, QuotaExceededError: class extends Error {},
}))

import Anthropic from '@anthropic-ai/sdk'
import { NextRequest } from 'next/server'
import { GET as getEvidence } from '@/app/api/concierge/evidence/[requestId]/route'
import { POST } from '@/app/api/v1/concierge/route'
import { assertAgentAllowed, QuotaExceededError } from '@/lib/ai/orchestrator'
import { FALLBACK_REPLY } from '@/lib/concierge/reply'
import { callLLM } from '@/lib/llm/pool'
import { isPaused, reportOutcome } from '@/lib/llm/router'

const FLAGS = ['CONCIERGE_TRACE_ENABLED', 'CONCIERGE_EVIDENCE_ENABLED', 'LLM_POOL_ENABLED', 'LLM_ROUTER_ENABLED', 'TEST_POOL_HAS_CLAUDE', 'TEST_CIRCUIT_OPEN']
const output = {
  reply: 'Zaprite ventil.', topic: 'new_job', actions: [],
  slots: { category: 'vodovodna-dela', description: 'Pušča cev', location: 'Koper' },
}
const master = (id: string, city: string, verified = true) => ({
  id, business_name: `Mojster ${id}`, is_verified: verified, is_available: true, avg_rating: 5, total_reviews: 3, hourly_rate: 30,
  profiles: { location_city: city, email: 'skrivno@example.com', phone: '040000000' },
})
let ip = 0
const ask = async (body: object = { message: 'Pušča cev, Koper' }) => {
  const res = await POST(new NextRequest('http://localhost/api/v1/concierge', {
    method: 'POST', headers: { 'x-forwarded-for': `10.2.0.${ip}` }, body: JSON.stringify({ language: 'sl', ...body }),
  }))
  return { status: res.status, data: (await res.json()).data }
}
const evidence = async (requestId: string) => {
  const res = await getEvidence(new Request('http://localhost'), { params: Promise.resolve({ requestId }) })
  return { status: res.status, body: await res.json() }
}
const signIn = (id: string) => getUser.mockResolvedValue({ data: { user: { id } } })

beforeEach(() => {
  jest.clearAllMocks()
  for (const method of ['log', 'warn', 'error'] as const) jest.spyOn(console, method).mockImplementation(() => {})
  events.length = usage.length = 0
  traceDown = false
  ip++
  process.env.ANTHROPIC_API_KEY = 'test'
  getUser.mockResolvedValue({ data: { user: null } })
  masters.mockResolvedValue([master('a', 'Maribor'), master('b', 'Koper'), master('c', 'Koper', false)])
  create.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(output) }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } })
  chat.mockResolvedValue({ content: '```json\n' + JSON.stringify(output) + '\n```', model: 'other-model', usage: { inputTokens: 7, outputTokens: 3 }, costUsd: 0.01 })
})
afterEach(() => { FLAGS.forEach((f) => delete process.env[f]); jest.restoreAllMocks() })

describe('trace and evidence', () => {
  it('write nothing while the flag is off, and the answer is the same with it on', async () => {
    const off = await ask()
    expect(events).toEqual([])
    process.env.CONCIERGE_TRACE_ENABLED = 'true'
    const on = await ask()
    // request_id is random for every request, with or without the trace. Everything else must match.
    expect(off.data.meta.request_id).toEqual(expect.any(String))
    expect(on.data.meta.request_id).not.toBe(off.data.meta.request_id)
    on.data.meta.request_id = off.data.meta.request_id
    expect(on).toEqual(off)
    expect(events.map((e) => e.event_type)).toEqual(['description_received', 'category_detected', 'match_found', 'match_found', 'recommendation_generated'])
  })

  it('explain exactly the craftsmen on the card, without personal data', async () => {
    process.env.CONCIERGE_TRACE_ENABLED = process.env.CONCIERGE_EVIDENCE_ENABLED = 'true'
    const { data } = await ask()
    const { status, body } = await evidence(data.meta.request_id)
    expect(status).toBe(200)
    const { recommendations } = body.data
    expect(recommendations.map((r: any) => r.masterId)).toEqual(data.cards.find((c: any) => c.type === 'providers').providers.map((p: any) => p.id))
    expect(recommendations[0]).toMatchObject({ rank: 1, masterId: 'b', price: 30, availability: 'available', distance: null })
    expect(recommendations[0].reasons).toContain('Isti kraj: Koper')
    expect(recommendations[1].reasons.join()).not.toContain('Isti kraj')
    expect(JSON.stringify(events)).not.toMatch(/Pušča|skrivno|040000000/)
  })

  it('are only for the owner when the visitor is signed in', async () => {
    process.env.CONCIERGE_TRACE_ENABLED = process.env.CONCIERGE_EVIDENCE_ENABLED = 'true'
    signIn('u1')
    const { data } = await ask()
    expect((await evidence(data.meta.request_id)).status).toBe(200)
    signIn('u2')
    expect((await evidence(data.meta.request_id)).status).toBe(404)
  })

  it('never break the answer when the write fails', async () => {
    process.env.CONCIERGE_TRACE_ENABLED = 'true'
    traceDown = true
    const { status, data } = await ask()
    expect(status).toBe(200)
    expect(data.reply).toContain('Zaprite ventil.')
  })
})

describe('LLM pool', () => {
  beforeEach(() => { signIn('u1'); create.mockRejectedValue(new Anthropic.InternalServerError(529, undefined, 'overloaded', new Headers())) })

  it('is not used while the flag is off', async () => {
    expect((await ask()).data.reply).toBe(FALLBACK_REPLY.sl)
    expect(chat).not.toHaveBeenCalled()
  })

  it('answers after a Claude failure and counts towards the quota', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    const { data } = await ask()
    expect(data.reply).toContain('Zaprite ventil.')
    expect(data.cards.map((c: any) => c.type)).toContain('providers')
    expect(usage).toEqual([expect.objectContaining({ user_id: 'u1', model_used: 'other-model', tokens_input: 7, cost_usd: 0.01 })])
  })

  it('sends invalid JSON on to the next provider and counts both once', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    process.env.LLM_PROVIDER_ORDER = 'anthropic,openai,gemini'
    chat.mockResolvedValueOnce({ content: 'Živjo', model: 'first', usage: { inputTokens: 5, outputTokens: 1 }, costUsd: 0.002 })
    const { data } = await ask()
    delete process.env.LLM_PROVIDER_ORDER
    expect(data.reply).toContain('Zaprite ventil.')
    expect(chat.mock.calls.map(([, options]) => options.provider)).toEqual(['openai', 'gemini'])
    expect(usage).toEqual([expect.objectContaining({ model_used: 'other-model', tokens_input: 12, cost_usd: 0.012 })])
  })

  it('counts a question once, also when Claude gave a useless answer first', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    create.mockResolvedValue({ content: [{ type: 'text', text: 'Živjo' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } })
    expect((await ask()).data.reply).toContain('Zaprite ventil.')
    expect(create).toHaveBeenCalledTimes(2)
    expect(usage).toEqual([expect.objectContaining({ model_used: 'other-model', tokens_input: 27, tokens_output: 23 })])
    expect(usage[0].cost_usd).toBeCloseTo(0.01024)
  })

  it('stops when Claude and the pool together reach the cost limit of the question', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    process.env.LLM_PROVIDER_ORDER = 'openai,gemini'
    chat.mockResolvedValue({ content: 'Živjo', model: 'first', usage: { inputTokens: 5, outputTokens: 1 }, costUsd: 5 })
    expect((await ask()).data.reply).toBe(FALLBACK_REPLY.sl)
    delete process.env.LLM_PROVIDER_ORDER
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('answers without an Anthropic key', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    delete process.env.ANTHROPIC_API_KEY
    expect((await ask()).data.reply).toContain('Zaprite ventil.')
    expect(create).not.toHaveBeenCalled()
  })

  it('is not asked when Claude answers', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    create.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(output) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
    await ask()
    expect(chat).not.toHaveBeenCalled()
  })

  it.each([['not JSON', 'Živjo'], ['an internal label', JSON.stringify({ ...output, reply: 'Povzetek: general_help.' })]])(
    'falls back safely on %s, and still counts the cost', async (_name, content) => {
      process.env.LLM_POOL_ENABLED = 'true'
      chat.mockResolvedValue({ content, model: 'other-model', usage: { inputTokens: 7, outputTokens: 3 }, costUsd: 0.01 })
      const { status, data } = await ask()
      expect(status).toBe(200)
      expect(data.reply).toBe(FALLBACK_REPLY.sl)
      expect(usage).toHaveLength(1)
    })

  it('falls back when every provider fails', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    chat.mockRejectedValue(new Error('down'))
    expect((await ask()).data.reply).toBe(FALLBACK_REPLY.sl)
  })

  it('LLM_ROUTER_ENABLED turns it on, with the model of the router, and skips a paused Claude', async () => {
    process.env.LLM_ROUTER_ENABLED = 'true'
    const request = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      id: 'x', choices: [{ message: { content: JSON.stringify(output) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 200 },
    })))
    try {
      for (let i = 0; i < 4; i++) expect((await ask({ message: `Pušča cev ${i}` })).data.reply).toContain('Zaprite ventil.')
      expect(chat).not.toHaveBeenCalled()
      expect(JSON.parse(request.mock.calls[0][1]!.body as string)).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'none' })
      expect(usage).toHaveLength(4)
      expect(usage[0]).toMatchObject({ model_used: 'gpt-6-luna', cost_usd: 0.0002 })
      const before = create.mock.calls.length
      await ask({ message: 'Pušča cev 5' })
      expect(create).toHaveBeenCalledTimes(before)
      // A guest has only Claude, paused or not
      getUser.mockResolvedValue({ data: { user: null } })
      await ask({ message: 'Pušča cev 6' })
      expect(create.mock.calls.length).toBeGreaterThan(before)
      expect(request).toHaveBeenCalledTimes(5)
    } finally {
      reportOutcome('anthropic', true)
    }
  })

  it('pauses Claude after three unusable answers, and asks it last when OpenAI fails', async () => {
    process.env.LLM_ROUTER_ENABLED = process.env.TEST_POOL_HAS_CLAUDE = 'true'
    signIn('u1')
    create.mockResolvedValue({ content: [{ type: 'text', text: 'Živjo' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } })
    const request = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      id: 'x', choices: [{ message: { content: JSON.stringify(output) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 },
    })))
    try {
      for (let i = 0; i < 3; i++) await ask()
      expect(isPaused('anthropic')).toBe(true)
      expect(chat).not.toHaveBeenCalled()
      request.mockRejectedValue(new Error('down'))
      expect((await ask()).data.reply).toContain('Zaprite ventil.') // from Claude, through the pool
      expect(chat).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: 'anthropic', maxRetries: 0 }))
      expect(isPaused('anthropic')).toBe(false) // it has just answered
    } finally {
      reportOutcome('anthropic', true)
      reportOutcome('openai', true)
    }
  })

  it.each([[401, 0], [503, 1]])('OpenAI error %i counts %i times as spent', async (status, times) => {
    process.env.LLM_ROUTER_ENABLED = 'true'
    jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('{}', { status }))
    const spent = { inputTokens: 0, outputTokens: 0, costUsd: 0 }
    try {
      await expect(callLLM([{ role: 'user', content: 'x' }], { maxCostUsd: 1, spent, exclude: ['anthropic'] })).rejects.toThrow('All LLM providers failed')
      expect(spent.costUsd > 0 ? 1 : 0).toBe(times)
      // A refused key pauses at once, a server error only after three
      expect(isPaused('openai')).toBe(status === 401)
    } finally {
      reportOutcome('openai', true)
    }
  })

  it('a refusal of OpenAI is final, and an open circuit stops OpenAI too', async () => {
    process.env.LLM_ROUTER_ENABLED = process.env.TEST_POOL_HAS_CLAUDE = 'true'
    signIn('u1')
    for (let i = 0; i < 3; i++) reportOutcome('anthropic', false)
    const request = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      id: 'x', choices: [{ message: { refusal: 'Ne.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 200 },
    })))
    try {
      expect((await ask()).data.reply).toBe(FALLBACK_REPLY.sl)
      expect(request).toHaveBeenCalledTimes(1)
      expect(create).not.toHaveBeenCalled()
      expect(chat).not.toHaveBeenCalled()
      expect(usage).toEqual([expect.objectContaining({ cost_usd: 0.0002 })])
      process.env.TEST_CIRCUIT_OPEN = 'true'
      await ask()
      expect(request).toHaveBeenCalledTimes(1)
    } finally {
      reportOutcome('anthropic', true)
    }
  })

  it.each([
    ['invalid JSON', { content: 'Živjo' }, 200, true],
    ['nothing', { content: '' }, 200, true],
    ['a refusal', { refusal: 'Ne.' }, 200, false],
    ['a rejected request', {}, 400, false],
  ])('pauses OpenAI only for its own fault: %s', async (_name, message, status, paused) => {
    process.env.LLM_ROUTER_ENABLED = 'true'
    signIn('u1')
    create.mockResolvedValue({ content: [{ type: 'text', text: 'Živjo' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } })
    jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      id: 'x', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 },
    }), { status }))
    try {
      for (let i = 0; i < 3; i++) await ask()
      expect(global.fetch).toHaveBeenCalledTimes(3)
      expect(isPaused('openai')).toBe(paused)
    } finally {
      reportOutcome('anthropic', true)
      reportOutcome('openai', true)
    }
  })

  it.each([
    ['a refusal', () => create.mockResolvedValue({ content: [], stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 1 } })],
    ...[400, 413, 422].map((status) => [`${status}`, () => create.mockRejectedValue(Anthropic.APIError.generate(status, {}, 'no', new Headers()))] as const),
  ])('the router does not take the question to OpenAI after %s, and Claude is not paused', async (_name, prepare) => {
    process.env.LLM_ROUTER_ENABLED = 'true'
    signIn('u1')
    prepare()
    const request = jest.spyOn(global, 'fetch')
    for (let i = 0; i < 4; i++) expect((await ask()).data.reply).toBe(FALLBACK_REPLY.sl)
    expect(request).not.toHaveBeenCalled()
    expect(isPaused('anthropic')).toBe(false)
    // Without the router the pool works as before
    delete process.env.LLM_ROUTER_ENABLED
    process.env.LLM_POOL_ENABLED = 'true'
    expect((await ask()).data.reply).toContain('Zaprite ventil.')
  })

  it('does not go around the quota, and is not for guests', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    ;(assertAgentAllowed as jest.Mock).mockRejectedValueOnce(new QuotaExceededError('x'))
    expect((await ask()).status).toBe(429)
    getUser.mockResolvedValue({ data: { user: null } })
    expect((await ask()).data.reply).toBe(FALLBACK_REPLY.sl)
    expect(chat).not.toHaveBeenCalled()
  })
})
