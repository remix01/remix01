/** Paid AI endpoints outside the agent quota stop at a daily limit. */
const generate = jest.fn()
jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))
jest.mock('@/lib/ai/ai-security-middleware', () => ({ validateAIRequest: async () => ({ context: { userId: 'u1', tier: 'start' } }) }))
jest.mock('@ai-sdk/openai', () => ({ openai: (id: string) => id }))
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: (id: string) => id }))
jest.mock('ai', () => ({ streamText: (o: unknown) => { generate(o); return { toTextStreamResponse: () => new Response('ok') } } }))
jest.mock('@/lib/ai/langgraph', () => ({ runLangGraphChat: async (o: unknown) => { generate(o); return { output: 'ok' } } }))
jest.mock('@/lib/ai/langsmith', () => ({ getLangSmithStatus: () => ({}) }))
jest.mock('@/lib/ai/capabilities', () => ({ getAICapabilityStatus: () => ({}), hasMinimumAIStackReady: () => true }))
jest.mock('@/lib/agents/usage-logging', () => ({ safeLogAgentUsage: () => {} }))

import { NextRequest } from 'next/server'
import { POST as sandbox } from '@/app/api/sandbox/chat/route'
import { POST as langchain } from '@/app/api/ai/langchain/route'

const post = (route: (r: NextRequest) => Promise<Response>, body: object) =>
  route(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }))
const message = { role: 'user', content: 'x' }

beforeEach(() => {
  generate.mockClear()
  process.env.AI_SANDBOX_ENABLED = process.env.AI_LANGCHAIN_ENABLED = 'true'
})
afterAll(() => { delete process.env.AI_SANDBOX_ENABLED; delete process.env.AI_LANGCHAIN_ENABLED })

it('refuses an oversized sandbox conversation', async () => {
  expect((await post(sandbox, { messages: Array(41).fill(message) })).status).toBe(413)
  expect((await post(sandbox, { messages: [{ role: 'user', content: 'x'.repeat(50_000) }] })).status).toBe(413)
  expect(generate).not.toHaveBeenCalled()
})

it.each([['sandbox', sandbox, { messages: [message] }], ['langchain', langchain, { prompt: 'x' }]] as const)(
  '%s stops after 50 requests a day', async (_name, route, body) => {
    for (let i = 0; i < 50; i++) expect((await post(route, body)).status).toBe(200)
    expect((await post(route, body)).status).toBe(429)
    expect(generate).toHaveBeenCalledTimes(50)
  })
