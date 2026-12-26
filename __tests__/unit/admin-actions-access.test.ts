/** @jest-environment node */
const mockRequireAdmin = jest.fn()
const mockFrom = jest.fn()
const mockUpdateUser = jest.fn()
const mockCreateUser = jest.fn()
const mockUpsert = jest.fn()
const mockLog = jest.fn()
const mockGateway = new Proxy({}, { get: () => (...a: unknown[]) => mockUpsert(...a) })

jest.mock('@/lib/admin-auth', () => ({ requireAdmin: (...args: unknown[]) => mockRequireAdmin(...args) }))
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

it('requires super admin for staff appointments', async () => {
  await actions.addAsZaposleni('c1', 'SUPER_ADMIN').catch(() => {})
  expect(mockRequireAdmin).toHaveBeenCalledWith(['super_admin'])
})

it.each(['active admin', 'missing customer'])('refuses suspension of %s', async target => {
  if (target === 'active admin') rows.admin_users = { id: 'admin' }
  else rows.profiles = null
  await expect(actions.bulkSuspendStranke(['c1'])).rejects.toThrow()
  expect(mockUpsert).not.toHaveBeenCalled()
})

it.each(['deletePartner', 'updateStranka', 'bulkSuspendStranke', 'deactivateStranka', 'setUserRole'])(
  '%s guards the operation before using privileged clients', async name => {
    mockRequireAdmin.mockRejectedValue(new Error('FORBIDDEN'))
    await (actions as any)[name]('c1').catch(() => {})
    if (name === 'deletePartner') expect(mockRequireAdmin).toHaveBeenCalledWith(['super_admin'])
    else expect(mockRequireAdmin).toHaveBeenCalledWith(['super_admin', 'support'], 'write')
    expect(mockUpsert).not.toHaveBeenCalled()
  },
)

describe('database role permissions', () => {
  jest.doMock('@/lib/supabase/server', () => ({
    createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'a' } } }) } }),
  }))
  const { requireAdmin } = jest.requireActual<typeof import('@/lib/admin-auth')>('@/lib/admin-auth')

  it.each(['OPERATER', 'FINANCE', 'unknown'])('denies privileged writes by %s', async vloga => {
    rows.admin_users = { id: 'admin', vloga, aktiven: true }
    await expect(requireAdmin(['super_admin', 'support'], 'write')).rejects.toThrow('FORBIDDEN')
  })

  it('distinguishes basic status changes from edits and staff management', async () => {
    rows.admin_users = { id: 'admin', vloga: 'OPERATER', aktiven: true }
    await expect(requireAdmin(['super_admin', 'support'], 'status')).resolves.toMatchObject({ role: 'support' })
    rows.admin_users = { id: 'admin', vloga: 'MODERATOR', aktiven: true }
    await expect(requireAdmin(['super_admin', 'support'], 'write')).resolves.toMatchObject({ role: 'support' })
    await expect(requireAdmin(['super_admin'])).rejects.toThrow('FORBIDDEN')
  })
})

it('passes an existing inquiry from the authorized lookup to the original edit form', async () => {
  const page = (await import('@/app/admin/povprasevanja/[id]/page')).default
  const filter = jest.fn().mockReturnThis()
  mockFrom.mockImplementation((table: string) => ({
    select: jest.fn().mockReturnThis(),
    eq: filter,
    maybeSingle: async () => ({
      data: table === 'povprasevanja' ? { id: 'q', title: 'Test' } : null,
      error: null,
    }),
    order: async () => ({ data: [] }),
  }))
  const element = await page({ params: Promise.resolve({ id: 'q' }) })
  expect(filter).toHaveBeenCalledWith('id', 'q')
  expect(element?.props.data).toMatchObject({ id: 'q', title: 'Test' })
})

it('distinguishes a failed lookup from an absent inquiry', async () => {
  mockFrom.mockReturnValue({
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    single: async () => ({ data: null, error: { code: 'fixture' } }),
    maybeSingle: async () => ({ data: null, error: { code: 'fixture' } }),
  })
  await expect(actions.getAdminPovprasevanjeDetail('q')).rejects.toThrow('Povpraševanja')
})
