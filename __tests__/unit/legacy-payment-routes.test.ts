/** @jest-environment node */
const mockTouched = jest.fn()
const mockForbidden = () => new Proxy({}, { get: (_t, key) => { mockTouched(key); throw new Error('must not be used') } })
jest.mock('@/lib/stripe', () => ({ stripe: mockForbidden() }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: mockForbidden() }))

import * as resolve from '@/app/api/admin/disputes/[jobId]/resolve/route'
import * as confirm from '@/app/api/payments/confirm-completion/route'
import * as dispute from '@/app/api/payments/dispute/route'

it.each([
  ['resolve', resolve, '/api/admin/escrow/resolve-dispute'],
  ['confirm-completion', confirm, '/api/escrow/release'],
  ['dispute', dispute, '/api/escrow/dispute'],
])('%s answers 410, names the replacement and moves nothing', async (_name, route, replacement) => {
  expect(Object.keys(route)).toEqual(['POST'])
  const response = await route.POST()
  expect(response.status).toBe(410)
  await expect(response.json()).resolves.toMatchObject({ error: expect.any(String), replacement })
  expect(mockTouched).not.toHaveBeenCalled()
})
