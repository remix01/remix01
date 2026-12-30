/** /api/v1/concierge with the real limits, schema and output check; only the model and stores are mocked. */
const getUser = jest.fn()
const rpc = jest.fn()
const inserts: any[] = []
const create = jest.fn()
const cache = new Map<string, unknown>()

jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (table: string) => ({
      insert: async (row: unknown) => { inserts.push({ table, row }); return { error: null } },
      upsert: async () => ({ error: null }),
    }),
  },
}))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
jest.mock('@/lib/ai-cache', () => ({
  buildCacheKey: (key: string) => key,
  getCachedResponse: async (key: string) => cache.get(key) ?? null,
  setCachedResponse: async (key: string, value: string) => { cache.set(key, value) },
}))
jest.mock('@/lib/dal/categories', () => ({ getActiveCategoriesPublic: async () => [{ slug: 'vodovodna-dela', name: 'Vodovodna dela' }] }))
jest.mock('@/lib/dal/obrtniki', () => ({ listVerifiedObrtniki: async () => [] }))
jest.mock('@/lib/ai/ai-guard', () => ({ isAIAvailable: () => true }))
jest.mock('@/lib/ai/provider-pool', () => ({ getAnthropicClient: () => ({ messages: { create } }) }))
jest.mock('@/lib/ai/orchestrator', () => ({
  assertAgentAllowed: jest.fn(),
  AgentAccessError: class AgentAccessError extends Error {},
  QuotaExceededError: class QuotaExceededError extends Error {},
}))

import Anthropic from '@anthropic-ai/sdk'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/v1/concierge/route'
import { AgentAccessError, assertAgentAllowed, QuotaExceededError } from '@/lib/ai/orchestrator'
import { ConciergeReplySchema } from '@/lib/ai/structured-output'
import { BUDGET_REPLY, FALLBACK_REPLY } from '@/lib/concierge/reply'
import { aiGuestDailyLimiter, aiGuestLimiter } from '@/lib/rate-limit/limiters'

const allowed = assertAgentAllowed as jest.Mock
const slots = { category: 'vodovodna-dela', description: 'Pušča cev', location: 'Koper', urgency: 'today', budget: 'under_100' }
/** Everything is known, so nothing is asked for */
const good = { reply: 'Zaprite ventil in pokličite vodovodarja.', topic: 'new_job', slots, actions: [{ type: 'browse_providers', suggestion: '' }] }
const modelSays = (output: unknown, stop_reason = 'end_turn') => ({
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }],
  stop_reason,
  usage: { input_tokens: 1000, output_tokens: 200 },
})
let ip = 0
const ask = async (body: Record<string, unknown> = {}, address = `10.0.0.${ip}`) => {
  const res = await POST(new NextRequest('http://localhost/api/v1/concierge', {
    method: 'POST',
    headers: { 'x-forwarded-for': address },
    body: JSON.stringify({ message: 'Pušča cev', language: 'sl', ...body }),
  }))
  return { status: res.status, headers: res.headers, body: await res.json() }
}
const rpcCalls = (name: string) => rpc.mock.calls.filter(([fn]) => fn === name).map(([, args]) => args)
const types = (body: any) => body.data.actions.map((a: any) => a.type)
let log: jest.SpyInstance
const logged = () => JSON.parse(log.mock.calls.at(-1)![0])

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  log = jest.spyOn(console, 'log').mockImplementation(() => {})
  inserts.length = 0
  cache.clear()
  ip++
  process.env.ANTHROPIC_API_KEY = 'test'
  getUser.mockResolvedValue({ data: { user: null } })
  allowed.mockResolvedValue(undefined)
  rpc.mockResolvedValue({ data: true, error: null })
  create.mockResolvedValue(modelSays(good))
})
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers() })

describe('guests', () => {
  it('get a Haiku reply with buttons, and only cached and request_id of the meta', async () => {
    const { status, body } = await ask()
    expect(status).toBe(200)
    expect(ConciergeReplySchema.strict().safeParse(body.data).success).toBe(true)
    expect(body.data.reply).toContain(good.reply)
    expect(types(body)).toEqual(['submit_inquiry', 'browse_providers'])
    expect(Object.keys(body.data.meta).sort()).toEqual(['cached', 'request_id'])
    expect(body.data.canSubmitInquiry).toBe(true)

    const [params] = create.mock.calls[0]
    expect(params.model).toBe('claude-haiku-5-5')
    expect(params.output_config.format.schema.additionalProperties).toBe(false)
    expect(params.output_config.format.schema.properties.actions.items.additionalProperties).toBe(false)
    expect(params).not.toHaveProperty('tools')
    expect(inserts).toEqual([])
  })

  it('logs the full meta without the message', async () => {
    const { body } = await ask()
    expect(logged()).toMatchObject({
      model: 'claude-haiku-5-5', intent: 'media_diagnosis', language: 'sl', tokens_in: 1000, tokens_out: 200,
      cost_usd: 0.0002, cached: false, fallback_used: false, request_id: body.data.meta.request_id, duration_ms: expect.any(Number),
    })
    expect(JSON.stringify(logged())).not.toMatch(/Pušča|10\.0\.0/)
  })

  it('settle the reservation with the actual cost, which is below the reserved one', async () => {
    await ask()
    const [reserved] = rpcCalls('reserve_guest_budget')
    expect(reserved).toMatchObject({ p_daily_limit: 5, p_model: 'claude-haiku-5-5' })
    expect(reserved.p_max_cost).toBeGreaterThan(0.0002)
    expect(JSON.stringify(reserved)).not.toContain('10.0.0')
    expect(rpcCalls('settle_guest_budget')).toEqual([{ p_request_id: reserved.p_request_id, p_actual_cost: 0.0002 }])
  })

  it('get a clean limit reply after 20 messages, and a new count at midnight UTC', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-10T22:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] })
    for (let i = 0; i < 20; i++) {
      jest.advanceTimersByTime(5000) // stays under the limit per minute
      expect((await ask({ message: `vprašanje ${i}` })).status).toBe(200)
    }
    const { status, headers, body } = await ask({ message: 'vprašanje 21' })
    expect(status).toBe(429)
    expect(body.data.reply).toBe('Dnevni limit je dosežen, poskusi jutri.')
    expect(types(body)).toEqual(['submit_inquiry'])
    expect(ConciergeReplySchema.safeParse(body.data).success).toBe(true)
    expect(Number(headers.get('Retry-After'))).toBe(2 * 3600 - 100)
    expect(create).toHaveBeenCalledTimes(20)
    expect((await ask({ message: 'drug obiskovalec' }, '10.9.9.9')).status).toBe(200)

    jest.setSystemTime(new Date('2027-01-11T00:00:01Z'))
    expect((await ask({ message: 'nov dan' })).status).toBe(200)
  })

  it('get the same limit reply when the shared budget is spent, without a model call', async () => {
    rpc.mockResolvedValue({ data: false, error: null })
    const { status, body } = await ask()
    expect(status).toBe(429)
    expect(types(body)).toEqual(['submit_inquiry'])
    expect(create).not.toHaveBeenCalled()
    expect(cache.size).toBe(0)
  })

  it('have a monthly limit of 20 USD only with AI_BUDGET_MODE=enforce', async () => {
    try {
      process.env.AI_BUDGET_MODE = 'measure'
      await ask()
      expect(rpcCalls('reserve_guest_budget_monthly')).toEqual([])

      process.env.AI_BUDGET_MODE = 'enforce'
      cache.clear()
      create.mockClear()
      rpc.mockResolvedValue({ data: 'month', error: null })
      const { status, headers, body } = await ask()
      expect([status, body.data.reply]).toEqual([429, BUDGET_REPLY.month.sl])
      expect(Number(headers.get('Retry-After'))).toBeGreaterThan(0)
      expect(rpcCalls('reserve_guest_budget_monthly')[0]).toMatchObject({ p_daily_limit: 5, p_monthly_limit: 20 })
      expect(create).not.toHaveBeenCalled()

      rpc.mockResolvedValue({ data: 'reserved', error: null })
      expect((await ask()).status).toBe(200)
      expect(create).toHaveBeenCalledTimes(1)

      cache.clear()
      rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
      expect((await ask()).status).toBe(503)
      expect(create).toHaveBeenCalledTimes(1)
    } finally {
      delete process.env.AI_BUDGET_MODE
    }
  })

  it('never reach the model when the budget cannot be checked', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'function does not exist' } })
    const { status, body } = await ask()
    expect(status).toBe(200)
    expect(body.data.reply).toBe(FALLBACK_REPLY.sl)
    expect(create).not.toHaveBeenCalled()
  })

  it('get a clean reply when they ask too fast, and their IP address is only stored hashed', async () => {
    const minute = jest.spyOn(aiGuestLimiter, 'check')
    const daily = jest.spyOn(aiGuestDailyLimiter, 'check')
    for (let i = 0; i < 20; i++) await ask()
    const { status, body } = await ask()
    expect(status).toBe(429)
    expect(body.data.reply).toContain('čez minuto')
    expect(types(body)).toEqual(['submit_inquiry'])
    expect(new Set(minute.mock.calls.map(([key]) => key)).size).toBe(1)
    expect(minute.mock.calls[0][0]).toMatch(/^ip:[0-9a-f]{64}$/)
    expect(daily.mock.calls[0][0]).toMatch(/^\d{4}-\d\d-\d\d:[0-9a-f]{64}$/)
  })
})

describe('model output', () => {
  it.each([
    ['not JSON', 'Živjo'],
    ['an internal label', { ...good, reply: 'Povzetek: general_help.' }],
    ['a raw path', { ...good, reply: 'Pojdite na /#oddaj-povprasevanje.' }],
    ['no reply', { actions: [] }],
  ])('is asked for once more after %s, then replaced by a safe reply that is not cached', async (_name, output) => {
    create.mockResolvedValue(modelSays(output))
    const { status, body } = await ask()
    expect(status).toBe(200)
    expect(create).toHaveBeenCalledTimes(2)
    expect(body.data.reply).toBe(FALLBACK_REPLY.sl)
    expect(types(body)).toEqual(['submit_inquiry'])
    expect(JSON.stringify(body)).not.toMatch(/general_help|\/#/)
    expect(cache.size).toBe(0)
    expect(logged().fallback_used).toBe(true)
    expect(rpcCalls('settle_guest_budget')[0].p_actual_cost).toBeCloseTo(0.0004)
  })

  it('uses a valid second try', async () => {
    create.mockResolvedValueOnce(modelSays(good, 'max_tokens'))
    expect((await ask()).body.data.reply).toContain(good.reply)
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('drops an unknown action and keeps the reply', async () => {
    create.mockResolvedValue(modelSays({ ...good, actions: [{ type: 'delete_account', suggestion: '' }, null, { type: 'Contact_Human', suggestion: '' }] }))
    const { body } = await ask()
    expect(body.data.reply).toContain(good.reply)
    expect(types(body)).toEqual(['submit_inquiry', 'contact_human'])
  })

  it('settles after a model error: nothing for an error response, the full cost for a timeout', async () => {
    create.mockRejectedValue(new Anthropic.InternalServerError(529, undefined, 'overloaded', new Headers()))
    expect((await ask()).body.data.reply).toBe(FALLBACK_REPLY.sl)
    expect(rpcCalls('settle_guest_budget')[0].p_actual_cost).toBe(0)

    create.mockRejectedValue(new Anthropic.APIConnectionTimeoutError())
    await ask()
    const reserved = rpcCalls('reserve_guest_budget')[1].p_max_cost
    expect(rpcCalls('settle_guest_budget')[1].p_actual_cost).toBeCloseTo(reserved / 2)
  })
})

describe('signed-in users', () => {
  beforeEach(() => getUser.mockResolvedValue({ data: { user: { id: 'u1' } } }))

  it('get one Sonnet call that counts towards their own quota, not the guest budget', async () => {
    expect((await ask()).status).toBe(200)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0].model).toBe('claude-sonnet-5-5')
    expect(allowed).toHaveBeenCalledWith('u1', 'work_description')
    expect(inserts).toEqual([{ table: 'ai_usage_logs', row: expect.objectContaining({ user_id: 'u1', agent_type: 'onboarding_assistant', tokens_input: 1000, cost_usd: 0.004 }) }])
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each(['measure', 'enforce'])('AI_BUDGET_MODE=%s: a server error may have cost something, a refusal did not', async (mode) => {
    process.env.AI_BUDGET_MODE = mode
    rpc.mockResolvedValue({ data: null, error: null })
    try {
      create.mockRejectedValue(new Anthropic.InternalServerError(500, undefined, 'failed', new Headers()))
      expect((await ask()).body.data.reply).toBe(FALLBACK_REPLY.sl)
      const reserved = rpcCalls('reserve_ai_budget')[0].p_max_cost
      expect(rpcCalls('settle_ai_budget')[0].p_actual_cost).toBeCloseTo(reserved / 2, 5)

      create.mockRejectedValue(new Anthropic.InternalServerError(529, undefined, 'overloaded', new Headers()))
      await ask()
      expect(rpcCalls('settle_ai_budget')[1].p_actual_cost).toBe(0)
    } finally {
      delete process.env.AI_BUDGET_MODE
    }
  })

  it('cannot ask on behalf of somebody else', async () => {
    await ask({ userId: 'u2', user_id: 'u2', user: { id: 'u2' } })
    expect(allowed).toHaveBeenCalledWith('u1', 'work_description')
    expect(inserts[0].row.user_id).toBe('u1')
  })

  it('get 429 with a reply at their quota, and 403 without access', async () => {
    allowed.mockRejectedValue(new QuotaExceededError('Dnevna kvota za "onboarding_assistant" dosežena'))
    const quota = await ask()
    expect(quota.status).toBe(429)
    expect(types(quota.body)).toEqual(['submit_inquiry'])

    allowed.mockRejectedValue(new AgentAccessError('Agent "work_description" zahteva PRO'))
    const denied = await ask()
    expect(denied.status).toBe(403)
    expect(denied.body).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })
    expect(JSON.stringify([quota.body, denied.body])).not.toMatch(/onboarding_assistant|work_description/)
    expect(create).not.toHaveBeenCalled()
  })
})

it.each([{ message: '' }, { message: 'a'.repeat(2001) }, { message: 5 }, { language: 'xx' }])('answers 400 to %j', async (body) => {
  expect((await ask(body)).status).toBe(400)
  expect(create).not.toHaveBeenCalled()
})
