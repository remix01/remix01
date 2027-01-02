/** @jest-environment node */
/** Every agent route refuses a visitor before anything is read, counted or sent to a model. */
import { readdirSync, readFileSync, statSync } from 'fs'
import { NextRequest } from 'next/server'

const mockClaude = jest.fn()
const mockDatabase = jest.fn()
const mockClaim = jest.fn()
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: class { static APIError = class extends Error {}; messages = { create: mockClaude, stream: mockClaude } } }))
jest.mock('@/lib/ai/provider-pool', () => ({ getAnthropicClient: () => ({ messages: { create: mockClaude } }) }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: new Proxy({}, { get: (_t, name) => (...args: unknown[]) => { mockDatabase(name, ...args); throw new Error('read') } }) }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: null }, error: null }) }, from: (...args: unknown[]) => { mockDatabase(...args); throw new Error('read') },
}) }))
jest.mock('@/lib/rate-limit/with-rate-limit', () => ({ withRateLimit: (_limiter: unknown, handler: unknown) => handler }))
jest.mock('@/lib/rate-limit/limiters', () => ({ apiLimiter: {}, checkAIRateLimit: async () => null, claimEndpointCall: mockClaim }))

const ROOT = 'app/api/agent'
const files = (directory: string): string[] => readdirSync(directory).flatMap((name) => {
  const path = `${directory}/${name}`
  return statSync(path).isDirectory() ? files(path) : name === 'route.ts' ? [path] : []
})
const handlers = files(ROOT).flatMap((file) =>
  [...readFileSync(file, 'utf8').matchAll(/export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/g)].map(([, method]) => [method, file]))

/** Open to everybody on purpose: a fixed price list and a pointer to the new address. They use nothing that costs or is private. */
const OPEN: Record<string, number> = { 'GET app/api/agent/pricing/route.ts': 200, 'POST app/api/agent/route.ts': 308 }

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = 'x'
  for (const level of ['error', 'warn', 'log'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  jest.clearAllMocks()
})

it('looks at all agent routes', () => expect(handlers.length).toBeGreaterThanOrEqual(15))

it.each(handlers)('%s %s', async (method, file) => {
  const handler = (await import(`@/${file.replace(/\.ts$/, '')}`))[method]
  const request = new NextRequest('http://localhost/x', { method, ...(method === 'GET' ? {} : { body: JSON.stringify({ message: 'x', povprasevanjeId: 'x', role: 'admin', userId: 'ana', ajpesId: '1', businessName: 'x' }) }) })
  const response: Response = await handler(request, { params: Promise.resolve({ agentType: 'offer_comparison' }) })
  expect(response.status).toBe(OPEN[`${method} ${file}`] ?? 401)
  for (const used of [mockClaude, mockDatabase, mockClaim]) expect(used).not.toHaveBeenCalled()
})
