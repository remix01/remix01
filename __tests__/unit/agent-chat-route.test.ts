/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

const mockCreate = jest.fn()
const mockCache = new Map<string, string>()
let mockUser = 'ana'
let mockDb: ReturnType<typeof fakeSupabase>
jest.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error { constructor(public status: number) { super(`status ${status}`) } }
  return { __esModule: true, default: class { static APIError = APIError; messages = { create: mockCreate } } }
})
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: mockUser } }, error: null }) } }) }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (t: string) => Object.assign(mockDb.client.from(t), { upsert: async () => ({ error: null }) }) },
}))
jest.mock('@/lib/ai-cache', () => ({
  ...jest.requireActual('@/lib/ai-cache'),
  getCachedResponse: async (k: string) => mockCache.get(k) ?? null,
  setCachedResponse: async (k: string, v: string) => { mockCache.set(k, v) },
}))
jest.mock('@/lib/ai/telemetry', () => ({ emitAITelemetry: async () => {} }))

import Anthropic from '@anthropic-ai/sdk'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/agent/chat/route'

const send = (message = 'da') =>
  POST(new NextRequest('https://x.test/api', { method: 'POST', body: JSON.stringify({ message }) }), { params: Promise.resolve({}) })

beforeEach(() => {
  mockCreate.mockReset()
  mockCache.clear()
  mockUser = 'ana'
  process.env.ANTHROPIC_API_KEY = 'x'
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
  mockDb = fakeSupabase({})
})

it('never answers with a reply cached for another user', async () => {
  mockCreate.mockImplementation(async () => ({ content: [{ type: 'text', text: `za ${mockUser}` }], usage: { input_tokens: 1, output_tokens: 1 } }))
  expect((await (await send()).json()).message).toBe('za ana')
  expect((await (await send()).json()).cached).toBe(true)
  mockUser = 'bor'
  expect((await (await send()).json()).message).toBe('za bor')
})

it.each([[404, 502], [401, 502], [529, 502], [429, 429]])('reports an AI error %i as %i, not as signed out', async (ai, status) => {
  mockCreate.mockRejectedValue(new (Anthropic as any).APIError(ai))
  const res = await send()
  expect(res.status).toBe(status)
  expect((await res.json()).canonical_error.code).toBe('AI_API_ERROR')
})
