/** @jest-environment node */
/** What OpenAI and Gemini get, and what their answers cost. The real models: scripts/verify-fallback-models.ts */
const mockCreate = jest.fn()
const mockRpc = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { rpc: (...args: unknown[]) => mockRpc(...args) } }))
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { messages = { create: mockCreate } } }))
jest.mock('@/lib/env', () => ({
  env: { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'openai-key', GEMINI_API_KEY: 'gemini-key' },
  hasAnthropicAI: () => true, hasOpenAI: () => true, hasGemini: () => true, hasPerplexity: () => false,
  isProduction: () => false, requireFeatureEnv: () => {},
}))
jest.mock('@/lib/ai/ai-guard', () => ({ isAIAvailable: () => true, AI_TIMEOUT_MS: { optional: 1000 } }))

import { execFileSync } from 'child_process'
import { _testExports, analyzeImageMultiProvider, calculateCost, chat } from '@/lib/ai/providers'
import { chatOpenAIOptions } from '@/lib/ai/langsmith'
import { callLLM } from '@/lib/llm/pool'

const fetchMock = jest.fn()
const json = (body: unknown, ok = true) => ({ ok, statusText: 'Not Found', headers: new Headers({ 'content-type': 'image/png' }), json: async () => body, arrayBuffer: async () => new ArrayBuffer(2) })
const openai = json({ choices: [{ message: { content: 'od OpenAI' } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } })
const gemini = json({
  candidates: [{ content: { parts: [{ text: 'razmislek', thought: true }, { text: 'od ' }, { text: 'Gemini' }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 150, thoughtsTokenCount: 50 },
})
const ask = (options = {}) => chat([{ role: 'user', content: 'Pušča cev' }], { temperature: 0.2, maxTokens: 500, systemPrompt: 'Si pomočnik.', ...options })
const sent = (call = 0) => ({ url: fetchMock.mock.calls[call][0], headers: fetchMock.mock.calls[call][1].headers, body: JSON.parse(fetchMock.mock.calls[call][1].body) })

beforeEach(() => {
  mockCreate.mockReset().mockRejectedValue(new Error('down'))
  global.fetch = fetchMock.mockReset()
  for (const key of Object.keys(_testExports.providerStats)) delete _testExports.providerStats[key]
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})

it('OpenAI: new token limit, no reasoning, no temperature, its own price', async () => {
  fetchMock.mockResolvedValue(openai)
  const result = await ask({ provider: 'openai' })
  expect(sent().body).toEqual({
    model: 'gpt-6-luna', max_completion_tokens: 500, reasoning_effort: 'none',
    messages: [{ role: 'system', content: 'Si pomočnik.' }, { role: 'user', content: 'Pušča cev' }],
  })
  expect(result).toMatchObject({ content: 'od OpenAI', model: 'gpt-6-luna' })
  expect(result.costUsd).toBeCloseTo(0.0002)
})

it('OpenAI: an older model that the caller names keeps its parameters', async () => {
  fetchMock.mockResolvedValue(openai)
  await ask({ provider: 'openai', model: 'gpt-4.1' })
  expect(sent().body).toMatchObject({ model: 'gpt-4.1', max_tokens: 500, temperature: 0.2 })
  expect(sent().body).not.toHaveProperty('reasoning_effort')
})

it('Gemini: least thinking, key out of the address, tokens as Google counted them', async () => {
  fetchMock.mockResolvedValue(gemini)
  const result = await ask({ provider: 'gemini' })
  expect(sent().url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent')
  expect(sent().headers['x-goog-api-key']).toBe('gemini-key')
  expect(sent().body.generationConfig).toEqual({ maxOutputTokens: 500, thinkingConfig: { thinkingLevel: 'minimal' } })
  expect(result).toMatchObject({ content: 'od Gemini', usage: { inputTokens: 1000, outputTokens: 200 } })
  expect(result.costUsd).toBeCloseTo(0.0008)
})

it('goes from Claude to OpenAI to Gemini', async () => {
  fetchMock.mockResolvedValueOnce(json({}, false)).mockResolvedValueOnce(gemini)
  await expect(ask()).resolves.toMatchObject({ provider: 'gemini' })
  expect(mockCreate).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it.each([['blocked', { promptFeedback: { blockReason: 'SAFETY' } }], ['cut off', { candidates: [{ finishReason: 'MAX_TOKENS', content: {} }] }]])(
  'Gemini: %s without text is a failure, not an empty answer', async (_name, body) => {
    fetchMock.mockResolvedValue(json(body))
    await expect(ask({ provider: 'gemini' })).rejects.toThrow('Gemini sent no answer')
  })

it('images go to the same models', async () => {
  fetchMock.mockResolvedValueOnce(openai)
  await expect(analyzeImageMultiProvider('https://x/a.png', 'Kaj je to?')).resolves.toMatchObject({ provider: 'openai', model: 'gpt-6-luna' })
  expect(sent().body).toMatchObject({ max_completion_tokens: 2048, reasoning_effort: 'none' })
  fetchMock.mockReset().mockResolvedValueOnce(json({})).mockResolvedValueOnce(gemini)
  await expect(analyzeImageMultiProvider('https://x/a.png', 'Kaj je to?', { provider: 'gemini' })).resolves.toMatchObject({ analysis: 'od Gemini', model: 'gemini-3.5-flash-lite' })
  expect(sent(1).body.contents[0].parts[1].inline_data.mime_type).toBe('image/png')
})

it.each([
  ['the default model', {}, { model: 'gpt-6-luna', max_completion_tokens: 1200, reasoning_effort: 'none' }, ['max_tokens', 'temperature']],
  ['an older model', { model: 'gpt-4.1', maxTokens: 300 }, { model: 'gpt-4.1', max_tokens: 300, temperature: 0.2 }, ['max_completion_tokens', 'reasoning_effort']],
])('LangChain sends the token limit of %s', async (_name, options, expected, absent) => {
  const { ChatOpenAI } = require('@langchain/openai')
  const request = jest.fn(async (..._args: any[]) => new Response(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } }))
  await new ChatOpenAI({ apiKey: 'k', ...chatOpenAIOptions(options), configuration: { fetch: request } }).invoke('x')
  const body = JSON.parse(request.mock.calls[0][1].body)
  expect(body).toMatchObject(expected)
  for (const key of absent) expect(body).not.toHaveProperty(key)
})

it('the pool reserves at the price of the new models', async () => {
  process.env.LLM_PROVIDER_ORDER = 'gemini,openai'
  fetchMock.mockResolvedValue(openai)
  // 1000 tokens of output: 0.0025 USD at Gemini, 0.0005 at OpenAI
  const result = await callLLM([{ role: 'user', content: 'x' }], { maxTokens: 1000, maxCostUsd: 0.001 })
  delete process.env.LLM_PROVIDER_ORDER
  expect(result.model).toBe('gpt-6-luna')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('knows the price of every default model', () => {
  expect(calculateCost('openai', 'gpt-6-luna', 1e6, 1e6)).toBeCloseTo(0.6)
  expect(calculateCost('gemini', 'gemini-3.5-flash-lite', 1e6, 1e6)).toBeCloseTo(2.8)
})

it('no route asks for a retired model', () => {
  let found = ''
  try { found = execFileSync('git', ['grep', '-nE', "(model:|\\|\\||return) '(gpt-4o|gpt-4o-mini|gemini-(1|2)\\.[0-9][a-z.-]*)'|openai\\('gpt-4", '--', 'app', 'lib'], { encoding: 'utf8' }) } catch { /* nothing found */ }
  expect(found).toBe('')
})

it.each([['openai', openai, 'gpt-6-luna', 0.0002], ['gemini', gemini, 'gemini-3.5-flash-lite', 0.0008]])('%s: the budget reserves and settles at the price of the model that is asked', async (provider, answer, model, cost) => {
  process.env.AI_BUDGET_MODE = 'enforce'
  mockRpc.mockReset().mockResolvedValue({ data: null, error: null })
  fetchMock.mockResolvedValue(answer)
  try {
    await ask({ provider, payer: { userId: '11111111-1111-4111-8111-111111111111' } })
  } finally {
    delete process.env.AI_BUDGET_MODE
  }
  const args = (name: string) => mockRpc.mock.calls.find(([fn]) => fn === name)![1]
  expect(args('reserve_ai_budget').p_model).toBe(model)
  expect(args('reserve_ai_budget').p_max_cost).toBeLessThan(0.002) // an unknown model would reserve over 0.017
  expect(args('settle_ai_budget').p_actual_cost).toBeCloseTo(cost)
})
