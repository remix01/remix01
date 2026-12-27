/** @jest-environment node */
const mockRequireAdmin = jest.fn()
const mockFrom = jest.fn()
const mockUpdateUser = jest.fn()
const mockCreateUser = jest.fn()
const mockUpsert = jest.fn()
const mockLog = jest.fn()
const mockGateway = new Proxy({}, { get: () => (...a: unknown[]) => mockUpsert(...a) })

jest.mock('@/lib/admin-auth', () => ({ requireAdmin: () => mockRequireAdmin() }))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: (t: string) => mockFrom(t),
    auth: { admin: { updateUserById: (...a: unknown[]) => mockUpdateUser(...a), createUser: (...a: unknown[]) => mockCreateUser(...a) } },
  },
  logAction: (...a: unknown[]) => mockLog(...a),
}))
jest.mock('@/lib/services/canonicalWriteGateway', () => ({ canonicalWriteGateway: mockGateway }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn() }))
jest.mock('@/lib/onboarding/state-machine', () => ({ transitionOnboardingState: jest.fn() }))
jest.mock('@/lib/notifications/matched-craftsmen', () => ({ emailMatchedCraftsmen: jest.fn() }))
jest.mock('@/lib/push-notifications', () => ({ sendPushToObrtnikiByCategory: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))

import * as actions from '@/app/admin/actions'

const rows: Record<string, unknown> = {}
beforeEach(() => {
  jest.resetAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1' })
  mockUpdateUser.mockResolvedValue({ error: null })
  rows.profiles = { id: 'c1', is_suspended: false }
  rows.admin_users = null
  mockFrom.mockImplementation((table: string) => {
    const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table], error: null }) }
    return q
  })
})

// Every export of a 'use server' file is a public endpoint
it.each(Object.keys(actions))('%s does nothing for a non-admin', async (name) => {
  mockRequireAdmin.mockRejectedValue(new Error('FORBIDDEN'))
  const outcome = await (actions as any)[name](['c1'], {}, {}).then(
    (value: any) => value?.success === false && value.error,
    (error: Error) => error.message,
  )
  expect(outcome).toBe('FORBIDDEN')
  for (const mock of [mockFrom, mockUpsert, mockUpdateUser, mockCreateUser]) expect(mock).not.toHaveBeenCalled()
})

describe('deactivateStranka', () => {
  it('blocks login, keeps the profile and records who did it', async () => {
    await expect(actions.deactivateStranka('c1')).resolves.toEqual({ success: true })
    expect(mockUpdateUser).toHaveBeenCalledWith('c1', { ban_duration: '876000h' })
    expect(mockUpsert).toHaveBeenCalledWith({ id: 'c1', is_suspended: true }, 'admin.deactivateStranka')
    expect(mockLog).toHaveBeenCalledWith('admin-1', 'CUSTOMER_DEACTIVATED', 'profiles', 'c1', expect.anything(), expect.anything())
  })

  it('refuses an administrator account', async () => {
    rows.admin_users = { id: 'a1' }
    await expect(actions.deactivateStranka('c1')).resolves.toMatchObject({ success: false })
    expect(mockUpdateUser).not.toHaveBeenCalled()
  })

  it('reports failures of a bulk run', async () => {
    mockUpdateUser.mockResolvedValueOnce({ error: new Error('auth down') })
    const result = await actions.bulkDeactivateStranke(['c1', 'c2'])
    expect(result).toEqual({ success: false, error: expect.stringContaining('1 od 2') })
  })

  it('lifts the login ban on reactivation', async () => {
    await actions.updateStrankaStatus('c1', 'AKTIVEN')
    expect(mockUpdateUser).toHaveBeenCalledWith('c1', { ban_duration: 'none' })
  })
})
