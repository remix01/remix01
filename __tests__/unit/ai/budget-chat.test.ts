/** @jest-environment node */
/** chat() with a payer, through the real wrapper of the budget. Only the network and the database are mocked. */
const mockRpc = jest.fn()
const mockCreate = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { rpc: (...args: unknown[]) => mockRpc(...args) } }))
jest.mock('@anthropic-ai/sdk', () => {
  const real = jest.requireActual('@anthropic-ai/sdk')
  return { ...real, __esModule: true, default: Object.assign(class { messages = { create: mockCreate } }, { APIError: real.APIError, APIConnectionError: real.APIConnectionError, APIUserAbortError: real.APIUserAbortError }) }
})
jest.mock('@/lib/env', () => ({
  env: { ANTHROPIC_API_KEY: 'k' },
  hasAnthropicAI: () => true, hasOpenAI: () => false, hasGemini: () => false, hasPerplexity: () => false,
}))
jest.mock('@/lib/ai/ai-guard', () => ({ isAIAvailable: () => true, AI_TIMEOUT_MS: { optional: 1000 } }))

import { APIError } from '@anthropic-ai/sdk'
import { chat } from '@/lib/ai/providers'
import { callLLM } from '@/lib/llm/pool'

const lost = APIError.generate(500, undefined, 'lost', new Headers({ 'retry-after-ms': '0' }))
const reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, output_tokens: 5 } }
const args = (fn: string) => mockRpc.mock.calls.filter(([name]) => name === fn).map(([, a]) => a)

beforeEach(() => {
  process.env.AI_BUDGET_MODE = 'enforce'
  mockRpc.mockReset().mockResolvedValue({ data: null, error: null })
  mockCreate.mockReset().mockRejectedValueOnce(lost).mockResolvedValue(reply)
  for (const level of ['warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { delete process.env.AI_BUDGET_MODE })

it('an admin job pays for a lost attempt even when the repeat succeeds', async () => {
  const messages = [{ role: 'user' as const, content: 'x' }]
  await expect(chat(messages, { maxTokens: 500, payer: { job: 'admin-briefing', adminId: 'a1' } })).resolves.toMatchObject({ content: 'ok' })
  expect(mockCreate.mock.calls.map(([, options]) => options.maxRetries)).toEqual([0, 0])
  const [reserved] = args('reserve_ai_budget')
  const [settled] = args('settle_ai_budget')
  expect(args('reserve_ai_budget')).toHaveLength(1) // one place in the number of calls per day
  expect(settled.p_actual_cost).toBeGreaterThan(reserved.p_max_cost / 3)
  expect(settled.p_actual_cost).toBeLessThan(reserved.p_max_cost)
})

it('the pool with a cost limit asks Claude once and counts the lost attempt', async () => {
  const spent = { inputTokens: 0, outputTokens: 0, costUsd: 0 }
  await expect(callLLM([{ role: 'user', content: 'x' }], { maxCostUsd: 1, spent })).rejects.toThrow('All LLM providers failed')
  expect(mockCreate.mock.calls).toEqual([[expect.anything(), expect.objectContaining({ maxRetries: 0 })]])
  expect(spent.costUsd).toBeGreaterThan(0)
})
