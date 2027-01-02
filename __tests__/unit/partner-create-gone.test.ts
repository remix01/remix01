/** @jest-environment node */
/** /api/partner/create wrote with the service role for any user id in the body. It is retired. */
const mockUsed = jest.fn()
const mockTrap = new Proxy({}, { get: (_t, key) => (...args: unknown[]) => { mockUsed(String(key), ...args); throw new Error('database used') } })
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: mockTrap }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => mockTrap, createAdminClient: () => mockTrap }))
jest.mock('@/lib/onboarding/state-machine', () => ({ transitionOnboardingState: (...a: unknown[]) => mockUsed('transition', ...a) }))

import * as route from '@/app/api/partner/create/route'

const OTHER = '00000000-0000-4000-8000-000000000001'
const call = (body: unknown) =>
  (route.POST as (req: Request) => Promise<Response>)(
    new Request('http://localhost/api/partner/create', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))

it.each([
  ['a profile of another user', { user_id: OTHER, company_name: 'Napad', email: 'x@example.com' }],
  ['missing fields', {}],
  ['invalid JSON', '{'],
])('answers 410 without reading or writing: %s', async (_name, body) => {
  const res = await call(body)
  expect(res.status).toBe(410)
  const json = await res.json()
  expect(json).toMatchObject({ ok: false, error: { code: 'ROUTE_GONE', details: { replacement: '/api/registracija-mojster' } } })
  expect(JSON.stringify(json)).not.toMatch(/Napad|onboarding|0000-4000/)
  expect(mockUsed).not.toHaveBeenCalled()
})

it('offers no other method', () => {
  expect(Object.keys(route)).toEqual(['POST'])
})
