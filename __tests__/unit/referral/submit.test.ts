/** A referral counts once, only for the signed-in craftsman, and the e-mail follows the saved row. */
import { NextRequest } from 'next/server'
import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
let user: { id: string; email_confirmed_at: string | null } | null
let accounts: Record<string, string>
let insertError: { message: string; code?: string } | null
const sendEmail = jest.fn(async (..._a: any[]) => {})

jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { created_at: accounts[id] } }, error: null }) } },
    from: (table: string) => {
      const query = db.client.from(table)
      if (table !== 'referrals' || !insertError) return query
      return { ...query, insert: async () => ({ data: null, error: insertError }) }
    },
  },
}))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }) }))
jest.mock('@/lib/email/sender', () => ({ sendEmail: (...a: any[]) => sendEmail(...a) }))

import { POST } from '@/app/api/referrals/submit/route'

const NEW = '00000000-0000-4000-8000-000000000001'
const REFERRER = '00000000-0000-4000-8000-000000000002'
const OTHER = '00000000-0000-4000-8000-000000000003'
const CUSTOMER = '00000000-0000-4000-8000-000000000004'
const CODE = 'LIFTGO_ABC123'
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const submit = (body: unknown) => POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  insertError = null
  user = { id: NEW, email_confirmed_at: daysAgo(1) }
  accounts = { [NEW]: daysAgo(2), [REFERRER]: daysAgo(90), [OTHER]: daysAgo(1), [CUSTOMER]: daysAgo(200) }
  db = fakeSupabase({
    profiles: [
      { id: NEW, role: 'obrtnik', referral_code: 'LIFTGO_NEW001', email: 'nov@example.com' },
      { id: REFERRER, role: 'obrtnik', referral_code: CODE, email: 'star@example.com', full_name: 'Ana <b>x</b>' },
      { id: OTHER, role: 'obrtnik', referral_code: 'LIFTGO_LATER1' },
      { id: CUSTOMER, role: 'narocnik', referral_code: 'LIFTGO_CUST01' },
    ],
    // Users can write to this row themselves, so its dates must not count
    obrtnik_profiles: [
      { id: NEW, created_at: daysAgo(0) }, { id: REFERRER, created_at: daysAgo(0) }, { id: OTHER, created_at: daysAgo(900) },
      { id: CUSTOMER, created_at: daysAgo(900) },
    ],
    referrals: [],
  }, { referrals: 'referred_id' })
})
afterEach(() => jest.restoreAllMocks())

const nothingHappened = () => {
  expect(db.writes).toEqual([])
  expect(sendEmail).not.toHaveBeenCalled()
}

it('saves the referral with its points in one write and then sends the e-mail', async () => {
  sendEmail.mockImplementation(async () => { expect(db.tables.referrals).toHaveLength(1) })
  const response = await submit({ referralCode: CODE })
  expect(response.status).toBe(200)
  expect(db.writes).toEqual([{ table: 'referrals', op: 'insert', payload: expect.objectContaining({
    referrer_id: REFERRER, referred_id: NEW, points_awarded: 100, reward_granted: true,
  }) }])
  expect(sendEmail).toHaveBeenCalledTimes(1)
  expect(sendEmail.mock.calls[0][0]).toBe('star@example.com')
  expect(sendEmail.mock.calls[0][1].html).toContain('Ana &lt;b&gt;x&lt;/b&gt;')
})

it('tells the referrer the sum of all their points', async () => {
  db.tables.referrals.push({ id: 'r0', referrer_id: REFERRER, referred_id: OTHER, points_awarded: 100 })
  await submit({ referralCode: CODE })
  expect(sendEmail.mock.calls[0][1].html).toContain('<strong>200</strong>')
})

it.each<[string, () => void, object, number]>([
  ['a guest', () => { user = null }, { referralCode: CODE }, 401],
  ['an unconfirmed address', () => { user!.email_confirmed_at = null }, { referralCode: CODE }, 403],
  ['a customer', () => { user!.id = CUSTOMER }, { referralCode: CODE }, 403],
  ['somebody else as the new craftsman', () => {}, { referralCode: CODE, newCraftworkerId: OTHER }, 403],
  ['the old form with two ids', () => {}, { referrerId: REFERRER, newCraftworkerId: NEW }, 400],
  ['their own code', () => {}, { referralCode: 'LIFTGO_NEW001' }, 400],
  ['a craftsman who joined later', () => {}, { referralCode: 'LIFTGO_LATER1' }, 400],
  ['the code of a customer', () => {}, { referralCode: 'LIFTGO_CUST01' }, 400],
  ['an unknown code', () => {}, { referralCode: 'LIFTGO_ZZZZZZ' }, 400],
  ['a code that is not text', () => {}, { referralCode: { like: '%' } }, 400],
  ['a craftsman of more than 30 days', () => { accounts[NEW] = daysAgo(31) }, { referralCode: CODE }, 400],
])('refuses %s', async (_name, arrange, body, status) => {
  arrange()
  expect((await submit(body)).status).toBe(status)
  nothingHappened()
})

it('counts the referral once, whoever the second referrer is', async () => {
  db.tables.referrals.push({ id: 'r0', referrer_id: OTHER, referred_id: NEW, points_awarded: 0 })
  expect((await submit({ referralCode: CODE })).status).toBe(409)
  nothingHappened()
})

it('lets only one of ten simultaneous requests count', async () => {
  const statuses = (await Promise.all(Array.from({ length: 10 }, () => submit({ referralCode: CODE })))).map((r) => r.status)
  expect(statuses.filter((s) => s === 200)).toHaveLength(1)
  expect(statuses.filter((s) => s === 409)).toHaveLength(9)
  expect(db.tables.referrals).toHaveLength(1)
  expect(sendEmail).toHaveBeenCalledTimes(1)
})

it('sends nothing and hides the reason when the row cannot be saved', async () => {
  insertError = { message: 'column points_awarded does not exist', code: 'PGRST204' }
  const response = await submit({ referralCode: CODE })
  expect(response.status).toBe(500)
  expect(await response.text()).not.toContain('points_awarded')
  nothingHappened()
})

it('keeps the referral when the e-mail fails', async () => {
  sendEmail.mockRejectedValue(new Error('resend'))
  expect((await submit({ referralCode: CODE })).status).toBe(200)
  expect(db.tables.referrals).toHaveLength(1)
})
