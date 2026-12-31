/** @jest-environment node */
import fs from 'fs'
import { fakeSupabase } from '../helpers/fakeSupabase'

let mockDb: any
let mockUser: any
const mockApi = {
  accounts: { create: jest.fn(), retrieve: jest.fn() },
  accountLinks: { create: jest.fn() },
}
// The package is replaced, not our wrapper: a method missing in the wrapper must fail here
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => mockApi) }))
jest.mock('@/lib/env', () => ({
  assertEnv: jest.fn(),
  isProduction: () => false,
  env: { STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_APP_URL: 'https://app.test' },
}))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockDb.from(t) } }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: mockUser }, error: null }) } }),
}))
jest.mock('@/lib/onboarding/state-machine', () => ({ transitionOnboardingState: jest.fn() }))

import { POST as createAccount } from '@/app/api/stripe/connect/create-account/route'
import { POST as createLink } from '@/app/api/stripe/connect/create-onboarding-link/route'
import { GET as getStatus } from '@/app/api/stripe/connect/status/route'
import { handleAccountUpdated } from '@/lib/stripe/handlers/connectAccount'

const ready = { id: 'acct_1', details_submitted: true, payouts_enabled: true, charges_enabled: false, capabilities: { transfers: 'active' } }
const link = (body = {}) => createLink(new Request('https://app.test/x', { method: 'POST', body: JSON.stringify(body) }))
let db: ReturnType<typeof fakeSupabase>
let profile: any

beforeEach(() => {
  process.env.STRIPE_CONNECT_ONBOARDING_ENABLED = 'true'
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
  mockUser = { id: 'p1', email: 'mojster@staging.invalid' }
  profile = { id: 'p1', stripe_account_id: null, stripe_onboarding_complete: null }
  db = fakeSupabase({ profiles: [{ id: 'p1', role: 'obrtnik' }, { id: 'c1', role: 'narocnik' }], obrtnik_profiles: [profile] })
  mockDb = db.client
  const byKey: Record<string, string> = {}
  mockApi.accounts.create.mockReset().mockImplementation(async (_: any, options: any) => ({
    id: (byKey[options?.idempotencyKey ?? Math.random()] ??= `acct_${Object.keys(byKey).length + 1}`),
  }))
  mockApi.accounts.retrieve.mockReset().mockResolvedValue(ready)
  mockApi.accountLinks.create.mockReset().mockResolvedValue({ url: 'https://connect.stripe.com/setup/x' })
})

describe('Stripe Connect registration', () => {
  it('creates one account for two clicks at once and saves it', async () => {
    const replies = await Promise.all([createAccount(), createAccount()].map(async (r) => (await r).json()))
    expect(replies.map((r) => r.accountId)).toEqual(['acct_1', 'acct_1'])
    expect(profile.stripe_account_id).toBe('acct_1')
    expect(mockApi.accounts.create.mock.calls[0][0].email).toBe('mojster@staging.invalid')
  })

  it('leaves the choice between a person and a company to the craftsman', async () => {
    await createAccount()
    expect(mockApi.accounts.create.mock.calls[0][0]).not.toHaveProperty('business_type')
  })

  it('does not replace an account that was saved meanwhile', async () => {
    mockApi.accounts.create.mockImplementation(async () => ((profile.stripe_account_id = 'acct_first'), { id: 'acct_second' }))
    expect(await (await createAccount()).json()).toEqual({ accountId: 'acct_first', alreadyExists: true })
    expect(profile.stripe_account_id).toBe('acct_first')
  })

  it('uses the existing account', async () => {
    profile.stripe_account_id = 'acct_1'
    expect(await (await createAccount()).json()).toEqual({ accountId: 'acct_1', alreadyExists: true })
    expect(mockApi.accounts.create).not.toHaveBeenCalled()
  })

  it('refuses guests and customers', async () => {
    mockUser = { id: 'c1', email: 'c@staging.invalid' }
    expect((await createAccount()).status).toBe(403)
    mockUser = null
    expect([(await createAccount()).status, (await link()).status, (await getStatus()).status]).toEqual([401, 401, 401])
    expect(mockApi.accounts.create).not.toHaveBeenCalled()
  })

  it('returns to a page that a craftsman can open', async () => {
    profile.stripe_account_id = 'acct_1'
    expect((await link()).status).toBe(200)
    const args = mockApi.accountLinks.create.mock.calls[0][0]
    expect(args).toMatchObject({ account: 'acct_1', type: 'account_onboarding' })
    for (const url of [args.return_url, args.refresh_url]) {
      expect(url).toBe('https://app.test/partner-dashboard/stripe-return')
      expect(fs.existsSync(`app${new URL(url).pathname}/page.tsx`)).toBe(true)
    }
  })

  it('refuses a link for the account of someone else', async () => {
    profile.stripe_account_id = 'acct_1'
    expect((await link({ accountId: 'acct_2' })).status).toBe(403)
    expect(mockApi.accountLinks.create).not.toHaveBeenCalled()
  })

  it.each([
    [ready, true],
    [{ ...ready, details_submitted: false }, false],
    [{ ...ready, payouts_enabled: false }, false],
    [{ ...ready, capabilities: { transfers: 'pending' } }, false],
  ])('status and webhook agree when an account is ready (%#)', async (account, complete) => {
    profile.stripe_account_id = 'acct_1'
    mockApi.accounts.retrieve.mockResolvedValue(account)

    expect((await (await getStatus()).json()).isComplete).toBe(complete)
    expect(profile.stripe_onboarding_complete).toBe(complete)
    // The table has no other Stripe Connect columns
    expect(db.writes.map((w) => Object.keys(w.payload))).toEqual([['stripe_onboarding_complete']])

    profile.stripe_onboarding_complete = !complete
    await handleAccountUpdated({ type: 'account.updated', data: { object: { id: 'acct_1' } } } as any)
    expect(profile.stripe_onboarding_complete).toBe(complete)
  })

  it.each([undefined, 'false', '1'])('refuses new registrations when the switch is %s', async (value) => {
    if (value === undefined) delete process.env.STRIPE_CONNECT_ONBOARDING_ENABLED
    else process.env.STRIPE_CONNECT_ONBOARDING_ENABLED = value

    expect((await createAccount()).status).toBe(503)
    expect((await (await getStatus()).json())).toMatchObject({ hasAccount: false, onboardingEnabled: false })
    profile.stripe_account_id = 'acct_1'
    expect((await createAccount()).status).toBe(503)
    expect((await link()).status).toBe(503)
    expect(mockApi.accounts.create).not.toHaveBeenCalled()
    expect(mockApi.accountLinks.create).not.toHaveBeenCalled()
    expect(db.writes).toEqual([])
    mockUser = null
    expect((await createAccount()).status).toBe(401)
  })

  it('keeps the state of existing accounts current when the switch is off', async () => {
    delete process.env.STRIPE_CONNECT_ONBOARDING_ENABLED
    profile.stripe_account_id = 'acct_1'
    expect(await (await getStatus()).json()).toMatchObject({ isComplete: true, onboardingEnabled: false })
    profile.stripe_onboarding_complete = false
    await handleAccountUpdated({ type: 'account.updated', data: { object: { id: 'acct_1' } } } as any)
    expect(profile.stripe_onboarding_complete).toBe(true)
  })

  it('ignores the webhook of an unknown account', async () => {
    await handleAccountUpdated({ type: 'account.updated', data: { object: { id: 'acct_other' } } } as any)
    expect(db.writes).toEqual([])
  })
})
