/** @jest-environment node */
const mockStream = jest.fn()
const mockSettle = jest.fn()
jest.mock('ai', () => ({ streamText: (options: unknown) => { mockStream(options); return { toTextStreamResponse: () => new Response('ok') } } }))
jest.mock('@ai-sdk/openai', () => ({ openai: (id: string) => id }))
jest.mock('@ai-sdk/anthropic', () => ({ anthropic: (id: string) => id }))
jest.mock('@/lib/ai/ai-security-middleware', () => ({ validateAIRequest: async () => ({ context: { userId: 'u1' } }) }))
jest.mock('@/lib/rate-limit/limiters', () => ({ withinDailyAILimit: async () => true }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))
jest.mock('@/lib/ai/budget', () => ({ ...jest.requireActual('@/lib/ai/budget'), reserveBudget: async () => ({ settle: mockSettle }) }))

import { NextRequest } from 'next/server'
import { POST } from '@/app/api/sandbox/chat/route'

const ask = async () => {
  await POST(new NextRequest('http://localhost/api/sandbox/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) }))
  return mockStream.mock.lastCall[0]
}
beforeAll(() => { process.env.AI_SANDBOX_ENABLED = 'true' })
beforeEach(() => { process.env.AI_BUDGET_MODE = 'enforce'; mockStream.mockClear(); mockSettle.mockClear() })
afterAll(() => { delete process.env.AI_BUDGET_MODE; delete process.env.AI_SANDBOX_ENABLED })

it('makes no hidden repeats while there is a budget, and changes nothing without one', async () => {
  expect(await ask()).toHaveProperty('maxRetries', 0)
  process.env.AI_BUDGET_MODE = 'off'
  expect(await ask()).not.toHaveProperty('maxRetries')
})
it.each([
  ['a finished answer', 'stop', { inputTokens: 1000, outputTokens: 100 }, 1],
  ['an error', 'error', { inputTokens: 1000, outputTokens: 100 }, 0],
  ['an answer without a count', 'stop', { inputTokens: undefined, outputTokens: undefined }, 0],
])('after %s settles %#', async (_name, finishReason, totalUsage, times) => {
  await (await ask()).onFinish({ finishReason, totalUsage })
  expect(mockSettle).toHaveBeenCalledTimes(times)
})
