/** @jest-environment node */
const mockCreate = jest.fn()
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { messages = { create: mockCreate } } }))
jest.mock('@/lib/env', () => ({
  env: { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k' },
  hasAnthropicAI: () => true, hasOpenAI: () => true, hasGemini: () => false, hasPerplexity: () => false,
}))
jest.mock('@/lib/ai/ai-guard', () => ({ isAIAvailable: () => true, AI_TIMEOUT_MS: { optional: 1000 } }))

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))
import { chat } from '@/lib/ai/providers'

const ask = (options = {}) => chat([{ role: 'user', content: 'x' }], { temperature: 0.2, maxTokens: 500, ...options })
const reply = { stop_reason: 'end_turn', content: [{ type: 'thinking' }, { type: 'text', text: 'ok' }], usage: { input_tokens: 1e6, output_tokens: 0 } }

it('leaves room for thinking and sends no temperature to the default model', async () => {
  mockCreate.mockResolvedValue(reply)
  await expect(ask()).resolves.toMatchObject({ content: 'ok', model: 'claude-sonnet-5-5', costUsd: 2 })
  const params = mockCreate.mock.calls[0][0]
  expect(params.max_tokens).toBeGreaterThan(500)
  expect(params).not.toHaveProperty('temperature')
})

it('keeps the parameters of older models', async () => {
  mockCreate.mockResolvedValue(reply)
  await ask({ provider: 'anthropic', model: 'claude-haiku-4-5-20251001' })
  expect(mockCreate.mock.lastCall[0]).toMatchObject({ max_tokens: 500, temperature: 0.2 })
})

it('uses the next provider after a refusal', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  mockCreate.mockResolvedValue({ ...reply, stop_reason: 'refusal', content: [] })
  global.fetch = jest.fn().mockResolvedValue({
    ok: true, json: async () => ({ choices: [{ message: { content: 'openai' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
  }) as any
  await expect(ask()).resolves.toMatchObject({ provider: 'openai', content: 'openai' })
})
