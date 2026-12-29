let mockMissing = ['SUPABASE_SERVICE_ROLE_KEY']
const mockAdminLoad = jest.fn()
jest.mock('@/lib/env', () => ({ getReadinessReport: () => ({ readiness: { required: [{ feature: 'supabase', missing: mockMissing }] } }) }))
jest.mock('@/lib/supabase-admin', () => {
  mockAdminLoad()
  throw new Error('Synthetic admin client initialization failure')
})
beforeEach(() => { jest.resetModules(); mockAdminLoad.mockClear(); mockMissing = ['SUPABASE_SERVICE_ROLE_KEY'] })
it('missing configuration can report degraded without initializing the admin client', async () => {
  const load = () => require('@/lib/supabase/readiness')
  expect(load).not.toThrow()
  expect(await load().checkDatabaseReadiness()).toBe(false)
  expect(mockAdminLoad).not.toHaveBeenCalled()
})
it('client initialization failure degrades the probe instead of throwing during route import', async () => {
  mockMissing = []
  const load = () => require('@/lib/supabase/readiness')
  expect(load).not.toThrow()
  expect(await load().checkDatabaseReadiness()).toBe(false)
  expect(mockAdminLoad).toHaveBeenCalledTimes(1)
})
