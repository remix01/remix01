/** The code entered at sign-up: one referrer per person, and nobody refers themselves. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
jest.mock('@/lib/supabase/server', () => ({ createAdminClient: () => db.client }))

import { processReferralCode } from '@/lib/referral/referralService'

beforeEach(() => {
  for (const level of ['error', 'warn', 'log'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  db = fakeSupabase({
    profiles: [{ id: 'a', referral_code: 'LIFTGO_AAAAAA' }, { id: 'b', referral_code: 'LIFTGO_BBBBBB' }],
    referrals: [],
  }, { referrals: 'referred_id' })
})
afterEach(() => jest.restoreAllMocks())

it('records the referrer', async () => {
  expect(await processReferralCode('LIFTGO_AAAAAA', 'new')).toBe(true)
  expect(db.tables.referrals).toEqual([expect.objectContaining({ referrer_id: 'a', referred_id: 'new' })])
})

it('refuses the own code', async () => {
  expect(await processReferralCode('LIFTGO_AAAAAA', 'a')).toBe(false)
  expect(db.writes).toEqual([])
})

it('refuses a second referrer, also at the same time', async () => {
  const results = await Promise.all([processReferralCode('LIFTGO_AAAAAA', 'new'), processReferralCode('LIFTGO_BBBBBB', 'new')])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(await processReferralCode('LIFTGO_BBBBBB', 'new')).toBe(false)
  expect(db.tables.referrals).toHaveLength(1)
})
