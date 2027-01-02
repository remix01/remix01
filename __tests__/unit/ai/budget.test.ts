/** @jest-environment node */
const mockRpc = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { rpc: (...args: unknown[]) => mockRpc(...args) } }))

import { APIConnectionError, APIError, APIUserAbortError } from '@anthropic-ai/sdk'
import { budgetMode, costUsd, maxCostUsd, paidBy, withBudget } from '@/lib/ai/budget'
import { aiLimitResponse, AIQuotaExhaustedError, AIQuotaUnavailableError } from '@/lib/rate-limit/ai-quota'

const USER = { userId: '11111111-1111-4111-8111-111111111111' }
const params = { model: 'claude-haiku-5-5', max_tokens: 100, messages: [{ role: 'user' as const, content: 'pipa' }] }
const create = jest.fn()
const ask = () => paidBy(USER, { messages: { create } } as any).messages.create(params)
const failure = (status: number) => APIError.generate(status, undefined, 'no', new Headers({ 'retry-after-ms': '0' }))
const once = maxCostUsd(params.model, params, params.max_tokens)
const settledCost = () => calls('settle_ai_budget')[0].p_actual_cost
const calls = (fn: string) => mockRpc.mock.calls.filter(([name]) => name === fn).map(([, args]) => args)

beforeEach(() => {
  mockRpc.mockReset().mockResolvedValue({ data: null, error: null })
  create.mockReset().mockResolvedValue({ usage: { input_tokens: 1000, output_tokens: 200 } })
  for (const level of ['warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { delete process.env.AI_BUDGET_MODE })

it.each([undefined, '', 'true', 'ENFORCE'])('is off for the setting %s and touches nothing', async (mode) => {
  if (mode !== undefined) process.env.AI_BUDGET_MODE = mode
  expect(budgetMode()).toBe('off')
  await ask()
  expect(create).toHaveBeenCalledWith(params)
  expect(mockRpc).not.toHaveBeenCalled()
})

it.each(['measure', 'enforce'])('%s: reserves the highest cost and settles the actual one', async (mode) => {
  process.env.AI_BUDGET_MODE = mode
  await ask()
  const [reserved] = calls('reserve_ai_budget')
  expect(reserved).toMatchObject({ p_enforce: mode === 'enforce', p_user_id: USER.userId, p_limits: [{ scope: 'users', day: 25, month: 250 }] })
  expect(calls('settle_ai_budget')).toEqual([{ p_request_id: reserved.p_request_id, p_actual_cost: 0.0002 }])
  expect(reserved.p_max_cost).toBeGreaterThan(0.0002)
})

describe('measuring never reaches the user', () => {
  beforeEach(() => { process.env.AI_BUDGET_MODE = 'measure' })
  it('over the limit', async () => {
    mockRpc.mockResolvedValue({ data: 'users/day', error: null })
    await expect(ask()).resolves.toBeDefined()
  })
  it('without the migration', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'function does not exist' } })
    await expect(ask()).resolves.toBeDefined()
    expect(calls('settle_ai_budget')).toEqual([])
  })
  it('without the database', async () => {
    mockRpc.mockRejectedValue(new Error('down'))
    await expect(ask()).resolves.toBeDefined()
  })
})

describe('enforcing', () => {
  beforeEach(() => { process.env.AI_BUDGET_MODE = 'enforce' })
  it.each([['users/day', 'day', 'jutri'], [`user:${USER.userId}/month`, 'month', 'prvega v mesecu']])('refuses %s with 429 and makes no call', async (over, period, text) => {
    mockRpc.mockResolvedValue({ data: over, error: null })
    const error = await ask().catch((e) => e)
    expect(error).toBeInstanceOf(AIQuotaExhaustedError)
    expect(error.period).toBe(period)
    const response = aiLimitResponse(error)! // also without AI_QUOTA_GUARD_ENABLED
    expect(response.status).toBe(429)
    expect((await response.json()).error).toContain(text)
    expect(create).not.toHaveBeenCalled()
  })
  it('answers 503 and makes no call when the limit cannot be checked', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    const error = await ask().catch((e) => e)
    expect(error).toBeInstanceOf(AIQuotaUnavailableError)
    expect(aiLimitResponse(error)!.status).toBe(503)
    expect(create).not.toHaveBeenCalled()
  })
  it.each([
    ['a refusal before the call ran', failure(400), 1, 0],
    ['an overload, three times', failure(529), 3, 0],
    ['a server error, three times', failure(500), 3, 3],
    ['an unknown error', new Error('socket closed'), 1, 1],
    ['the caller leaves', new APIUserAbortError(), 1, 1],
  ])('after %s: calls %i, full attempts charged %i', async (_name, error, made, charged) => {
    create.mockRejectedValue(error)
    await expect(ask()).rejects.toBe(error)
    expect(create).toHaveBeenCalledTimes(made)
    expect(settledCost()).toBeCloseTo(charged * once, 6)
  })
  it.each([
    ['a dropped connection', new APIConnectionError({ message: 'dropped' }), 1],
    ['a server error', failure(500), 1],
    ['an overload, which is not billed', failure(529), 0],
  ])('keeps the possible cost of %s when the repeat succeeds', async (_name, error, charged) => {
    create.mockRejectedValueOnce(error)
    await ask()
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenLastCalledWith(params, { maxRetries: 0 }) // the SDK must not repeat unseen
    expect(settledCost()).toBeCloseTo(0.0002 + charged * once, 6)
  })
  it('does not repeat more often than the caller allows', async () => {
    create.mockRejectedValue(failure(500))
    await expect(paidBy(USER, { messages: { create } } as any).messages.create(params, { maxRetries: 0 })).rejects.toBeDefined()
    expect(create).toHaveBeenCalledTimes(1)
  })
  it('keeps the reservation when the answer does not say what it cost', async () => {
    await withBudget(USER, { model: 'x', maxCostUsd: 1 }, async () => 'ok', () => null)
    expect(calls('settle_ai_budget')).toEqual([])
  })
  it('charges a job to the system, with its own number of calls per admin', async () => {
    await paidBy({ job: 'seo-pages', adminId: 'a1' }, { messages: { create } } as any).messages.create(params)
    const [args] = calls('reserve_ai_budget')
    expect(args.p_limits).toEqual([{ scope: 'system', day: 2, month: 20 }, { scope: 'job:seo-pages:a1', calls: 20 }])
    expect(args.p_user_id).toBeUndefined()
  })
})

it('prices a model that it does not know like the most expensive one', () => {
  expect(costUsd('new-model', 1_000_000, 0)).toBe(5)
})
it('counts every automatic repeat, and an image by itself instead of by its bytes', () => {
  const once = maxCostUsd('claude-sonnet-4-6', 'pipa', 100)
  expect(maxCostUsd('claude-sonnet-4-6', 'pipa', 100, 3)).toBeCloseTo(3 * once)
  const image = { type: 'image', source: { type: 'base64', data: 'x'.repeat(5_000_000) } }
  expect(maxCostUsd('claude-sonnet-4-6', [image], 100)).toBeLessThan(0.05)
})

/** A paid call without a payer is not in the budget. A new file must name its payer, or be added here on purpose. */
it('every file with a paid call names who pays', () => {
  const { execFileSync } = require('child_process')
  const read = (f: string) => require('fs').readFileSync(f, 'utf8')
  const files: string[] = execFileSync('git', ['grep', '-lE', '--untracked',
    'messages\\.(create|stream)\\(|streamText\\(|generateText\\(|new ChatOpenAI|https://(api\\.openai|generativelanguage|api\\.perplexity|api\\.voyageai)|[^a-zA-Z.]chat\\(\\[', '--', 'app', 'lib'],
    { encoding: 'utf8' }).trim().split('\n').filter((f: string) => /\.tsx?$/.test(f) && f !== 'lib/ai/budget.ts')
  expect(files.filter((f) => !/paidBy\(|withBudget\(|reserveBudget\(|payer: \{/.test(read(f))).sort()).toEqual([
    // see docs/AI_BUDGETS.md
    'lib/agents/code-change/claudePlanner.ts', // not used by any route
    'lib/agents/orchestrator-agent/OrchestratorAgent.ts', // not used by any route
    'lib/agents/orchestrator-agent/intentRouter.ts', // not used by any route
    'lib/ai/langsmith.ts', // app/api/ai/langchain reserves
    'lib/ai/patterns/dynamic-spawn.ts', // not used by any route
    'lib/ai/structured-output.ts', // app/api/v1/concierge reserves
    'lib/ai/super-agent.ts', // not used by any route
    'lib/llm/router.ts', // paidBy reserves
  ])
})
