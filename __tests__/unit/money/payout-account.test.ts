/** @jest-environment node */
/** The webhook of a Stripe account says whether a craftsman can be paid out: only for the craftsman who has this account. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
let mockFailure: 'select' | 'update' | null
const mockStripe = { accounts: { retrieve: jest.fn() } }
const mockDown = { eq: () => mockDown, maybeSingle: async () => ({ data: null, error: { message: 'down' } }), then: (ok: any) => ok({ error: { message: 'down' } }) } as any
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => {
  const query = mockDb.client.from(t)
  return mockFailure ? Object.assign(query, { [mockFailure]: () => mockDown }) : query
} } }))
jest.mock('@/lib/stripe/client', () => ({ stripe: mockStripe }))

import { syncConnectedAccountStatus } from '@/lib/stripe/handlers/shared'

const ready = { details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' } }
const payable = () => mockDb.tables.obrtnik_profiles.map((p) => p.stripe_onboarding_complete)

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  mockFailure = null
  mockStripe.accounts.retrieve.mockReset().mockResolvedValue(ready)
  mockDb = fakeSupabase({ obrtnik_profiles: [
    { id: 'bor', stripe_account_id: 'acct_bor', stripe_onboarding_complete: false }, { id: 'dan', stripe_account_id: 'acct_dan', stripe_onboarding_complete: false },
  ] })
})

it('opens payouts for the craftsman of this account only', async () => {
  await syncConnectedAccountStatus('acct_bor')
  expect(payable()).toEqual([true, false])
})

it('an unknown account changes nobody, and is never saved to a profile', async () => {
  await syncConnectedAccountStatus('acct_unknown')
  expect(mockDb.writes).toEqual([])
  expect(mockStripe.accounts.retrieve).not.toHaveBeenCalled()
})

it.each([{ details_submitted: false }, { payouts_enabled: false }, { capabilities: { transfers: 'pending' } }, { capabilities: undefined }])('closes payouts again: %j', async (change) => {
  mockDb.tables.obrtnik_profiles[0].stripe_onboarding_complete = true
  mockStripe.accounts.retrieve.mockResolvedValue({ ...ready, ...change })
  await syncConnectedAccountStatus('acct_bor')
  expect(payable()).toEqual([false, false])
})

it.each(['select', 'update'] as const)('an error of the database (%s) makes Stripe send the event again', async (operation) => {
  mockFailure = operation
  await expect(syncConnectedAccountStatus('acct_bor')).rejects.toThrow('down')
})
