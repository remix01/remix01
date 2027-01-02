/** @jest-environment node */
let mockResult: any
const mockSelect = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: () => ({ select: (c: string) => (mockSelect(c), { eq: () => ({ maybeSingle: async () => mockResult }) }) }) },
}))
process.env.ENABLE_ONBOARDING_GUARDS = 'true'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { assertCanAccessProviderDashboard } = require('@/lib/onboarding/guards')

const row = { business_name: 'A', description: 'B', verification_status: 'verified', is_verified: true, stripe_account_id: 'acct_1', stripe_onboarding_complete: true }

describe('onboarding guard', () => {
  it('lets a connected craftsman in and reads only columns that exist', async () => {
    mockResult = { data: row, error: null }
    await expect(assertCanAccessProviderDashboard('p1')).resolves.toBeUndefined()
    expect(mockSelect.mock.calls[0][0].split(', ')).toEqual(expect.arrayContaining(['stripe_onboarding_complete']))
    expect(mockSelect.mock.calls[0][0]).not.toContain('stripe_onboarded')
  })
  it('sends a craftsman without Stripe to a page of the partner dashboard', async () => {
    mockResult = { data: { ...row, stripe_onboarding_complete: false }, error: null }
    await expect(assertCanAccessProviderDashboard('p1')).rejects.toMatchObject({ state: 'payout_incomplete', redirectTo: '/partner-dashboard/stripe-return' })
  })
  it('does not take a database error for an incomplete profile', async () => {
    mockResult = { data: null, error: { message: 'down' } }
    await expect(assertCanAccessProviderDashboard('p1')).rejects.toThrow('profile not read')
  })
})
