/** @jest-environment node */
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))
jest.mock('@/lib/env', () => ({
  env: { VOYAGE_API_KEY: 'x' }, hasOpenAI: () => false, hasGemini: () => false, hasVoyageAPI: () => mockConfigured,
}))
let mockConfigured = true
import { generateEmbedding } from '@/lib/ai/rag'

const realFetch = global.fetch
afterEach(() => { global.fetch = realFetch; mockConfigured = true })

it.each([
  ['answers', async () => new Response(JSON.stringify({ data: [{ embedding: [1, 2] }] })), 1],
  ['refuses', async () => new Response('no', { status: 401 }), 0],
  ['fails with 5xx, so the outcome is not known', async () => new Response('no', { status: 503 }), 1],
  ['is cut off, so the outcome is not known', async () => { throw new Error('socket closed') }, 1],
])('reports a cost when the provider %s', async (_name, answer, times) => {
  global.fetch = answer as typeof fetch
  const onSpend = jest.fn()
  await generateEmbedding('pipa', onSpend).catch(() => {})
  expect(onSpend).toHaveBeenCalledTimes(times)
})

it('reports no cost without a provider', async () => {
  mockConfigured = false
  const onSpend = jest.fn()
  await expect(generateEmbedding('pipa', onSpend)).rejects.toThrow('No embedding API')
  expect(onSpend).not.toHaveBeenCalled()
})
