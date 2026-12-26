/** /api/ai/concierge: unchanged with the flags off, additive with them on. */
const inserts: Array<{ table: string; row: any }> = []
const getUser = jest.fn()
const setCachedResponse = jest.fn()
let cached: string | null = null
let aiAvailable = true
let mockTier = 'start'

jest.mock('@/lib/supabase-admin', () => {
  const from = (table: string) => {
    const query: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
        if (prop === 'insert') return (row: unknown) => { inserts.push({ table, row }); return query }
        if (prop === 'maybeSingle') return async () => ({ data: table === 'profiles' ? { id: 'u1', subscription_tier: mockTier } : null, error: null })
        return () => query
      },
    })
    return query
  }
  return { supabaseAdmin: { from } }
})
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
jest.mock('@/lib/rate-limit/limiters', () => ({ checkAIRateLimit: async () => null }))
jest.mock('@/lib/ai-cache', () => ({
  buildCacheKey: (key: string) => key,
  getCachedResponse: async () => cached,
  setCachedResponse: (...args: unknown[]) => setCachedResponse(...args),
}))
jest.mock('@/lib/ai/ai-guard', () => ({ ...jest.requireActual('@/lib/ai/ai-guard'), isAIAvailable: () => aiAvailable }))
jest.mock('@/lib/ai/orchestrator', () => ({
  executeAgent: jest.fn(),
  assertAgentAllowed: jest.fn(),
  AgentAccessError: class AgentAccessError extends Error {},
  QuotaExceededError: class QuotaExceededError extends Error {},
}))
jest.mock('@/lib/llm/pool', () => ({ callLLM: jest.fn() }))
jest.mock('@/lib/concierge/plan-and-match', () => ({ planAndMatch: jest.fn() }))

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/ai/concierge/route'
import { assertAgentAllowed, executeAgent, QuotaExceededError } from '@/lib/ai/orchestrator'
import { planAndMatch } from '@/lib/concierge/plan-and-match'
import { callLLM } from '@/lib/llm/pool'

const agent = executeAgent as jest.Mock
const pool = callLLM as jest.Mock
const allowed = assertAgentAllowed as jest.Mock
const planner = planAndMatch as jest.Mock
const FLAGS = ['CONCIERGE_TRACE_ENABLED', 'CONCIERGE_PLANNER_ENABLED', 'CONCIERGE_TRACE_RESPONSE_ENABLED', 'LLM_POOL_ENABLED']

const ask = async (city?: string, imageUrl?: string) => {
  const res = await POST(new NextRequest('http://localhost/api/ai/concierge', {
    method: 'POST',
    body: JSON.stringify({ message: 'Popravilo pipe v kopalnici', language: 'sl', imageUrl, ...(city ? { location: { lat: 0, lng: 0, city } } : {}) }),
  }))
  return res.json()
}

beforeEach(() => {
  jest.clearAllMocks()
  inserts.length = 0
  cached = null
  aiAvailable = true
  mockTier = 'start'
  allowed.mockResolvedValue(undefined)
  getUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
  agent.mockResolvedValue({ response: 'Odgovor agenta' })
  pool.mockResolvedValue({ content: 'Odgovor iz poola', model: 'm', usage: { inputTokens: 1, outputTokens: 2 }, costUsd: 0 })
  planner.mockResolvedValue('Predlog načrtovalca')
})
afterEach(() => FLAGS.forEach((f) => delete process.env[f]))

describe('all flags off', () => {
  it('keeps the response shape, cache key and side effects', async () => {
    const body = await ask()
    expect(Object.keys(body)).toEqual(['message', 'language', 'intent', 'usedAgents', 'canSubmitInquiry', 'topCategories'])
    expect(body.message).toContain('Odgovor agenta')
    expect(setCachedResponse.mock.calls[0][0]).toBe('concierge:u1:sl:Popravilo pipe v kopalnici')
    expect(planner).not.toHaveBeenCalled()
    expect(inserts).toEqual([])
  })

  it('keeps guest and cached shapes', async () => {
    cached = 'iz predpomnilnika'
    expect(Object.keys(await ask())).toEqual(['message', 'language', 'cached', 'intent', 'usedAgents'])
    cached = null
    getUser.mockResolvedValue({ data: { user: null } })
    expect(Object.keys(await ask())).toEqual(['message', 'language', 'intent', 'usedAgents', 'canSubmitInquiry'])
  })

  it('says so when the agent fails, without touching the pool or the cache', async () => {
    agent.mockRejectedValue(new Error('down'))
    expect((await ask()).message).toContain('AI pomočnik trenutno ni na voljo')
    expect(setCachedResponse).not.toHaveBeenCalled()
    expect(pool).not.toHaveBeenCalled()
  })
})

describe('what the user sees', () => {
  it('gives guests no internal label or path, in any language', async () => {
    getUser.mockResolvedValue({ data: { user: null } })
    for (const language of ['sl', 'en', 'hr', 'de', 'it']) {
      const res = await POST(new NextRequest('http://localhost/api/ai/concierge', {
        method: 'POST', body: JSON.stringify({ message: 'Montažo pohištva bi rabil', language }),
      }))
      const body = await res.json()
      expect(body.intent).toBe('general_help')
      expect(body.message.length).toBeGreaterThan(50)
      expect(body.message).not.toMatch(/general_help|#|\/mojstri/)
    }
  })

  it('caches the same question separately for each picture', async () => {
    for (const image of [undefined, 'https://x/a.jpg', 'https://x/b.jpg']) await ask(undefined, image)
    expect(new Set(setCachedResponse.mock.calls.map(([key]) => key)).size).toBe(3)
  })

  it('shows the agents that answered and does not cache a partial answer', async () => {
    mockTier = 'pro'
    agent.mockResolvedValueOnce({ response: 'Prvi odgovor' }).mockRejectedValue(new Error('down'))
    const body = await ask()
    expect(agent.mock.calls.length).toBeGreaterThan(1)
    expect(body.message).toContain('Prvi odgovor')
    expect(body.message).not.toContain('ni na voljo')
    expect(setCachedResponse).not.toHaveBeenCalled()
  })
})

describe('flags on', () => {
  it('traces three steps without the message text and exposes the id', async () => {
    process.env.CONCIERGE_TRACE_ENABLED = process.env.CONCIERGE_TRACE_RESPONSE_ENABLED = 'true'
    const body = await ask()
    expect(inserts.map((i) => i.row.event_type)).toEqual(['description_received', 'category_detected', 'recommendation_generated'])
    expect(new Set(inserts.map((i) => i.row.request_id))).toEqual(new Set([body._trace.requestId]))
    expect(JSON.stringify(inserts)).not.toContain('Popravilo')
  })

  it('answers from the planner in the same shape, under its own cache key', async () => {
    process.env.CONCIERGE_PLANNER_ENABLED = 'true'
    const body = await ask()
    expect(body).toMatchObject({ usedAgents: ['work_description'], canSubmitInquiry: true })
    expect(body.message).toContain('Predlog načrtovalca')
    expect(body).not.toHaveProperty('_trace')
    expect(agent).not.toHaveBeenCalled()
    expect(setCachedResponse.mock.calls[0][0]).toMatch(/^concierge:planner:/)
  })

  it('caches planner answers per city', async () => {
    process.env.CONCIERGE_PLANNER_ENABLED = 'true'
    for (const city of ['Koper', 'Ljubljana', ' koper ']) await ask(city)
    const keys = setCachedResponse.mock.calls.map(([key]) => key)
    expect(keys[0]).not.toBe(keys[1])
    expect(keys[0]).toBe(keys[2])
  })

  it('points a cached planner answer at the request that holds its evidence', async () => {
    process.env.CONCIERGE_PLANNER_ENABLED = process.env.CONCIERGE_TRACE_ENABLED = process.env.CONCIERGE_TRACE_RESPONSE_ENABLED = 'true'
    const first = await ask()
    cached = setCachedResponse.mock.calls[0][1]
    const second = await ask()
    expect(second).toMatchObject({ cached: true, message: first.message, _trace: first._trace })
  })

  it('does not reuse answers cached while tracing was off once it is on', async () => {
    process.env.CONCIERGE_PLANNER_ENABLED = 'true'
    await ask()
    process.env.CONCIERGE_TRACE_ENABLED = 'true'
    await ask()
    expect(setCachedResponse.mock.calls[0][0]).not.toBe(setCachedResponse.mock.calls[1][0])
  })

  it('uses the pool without a legacy provider, still enforcing the quota', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    aiAvailable = false
    agent.mockRejectedValue(new Error('AI unavailable'))
    expect((await ask()).message).toContain('Odgovor iz poola')
    expect(allowed).toHaveBeenCalledWith('u1', expect.any(String))

    pool.mockClear()
    allowed.mockRejectedValue(new QuotaExceededError('Dnevna kvota za "support_agent" dosežena'))
    expect((await ask()).message).toMatch(/^Današnje število AI odgovorov/)
    expect(pool).not.toHaveBeenCalled()
  })

  it('falls back to the agents when the planner has no answer', async () => {
    process.env.CONCIERGE_PLANNER_ENABLED = 'true'
    planner.mockResolvedValue(null)
    expect((await ask()).message).toContain('Odgovor agenta')
  })

  it('switches to the pool on failure and logs the usage', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    agent.mockRejectedValue(new Error('529'))
    expect((await ask()).message).toContain('Odgovor iz poola')
    expect(inserts.every((i) => i.table === 'ai_usage_logs')).toBe(true)
    expect(inserts[0].row).toMatchObject({ user_id: 'u1', tokens_output: 2 })
  })

  it('does not let the pool bypass the quota', async () => {
    process.env.LLM_POOL_ENABLED = 'true'
    agent.mockRejectedValue(new QuotaExceededError('Dnevna kvota za "support_agent" dosežena'))
    expect((await ask()).message).toMatch(/^Današnje število AI odgovorov/)
    expect(pool).not.toHaveBeenCalled()
  })
})
