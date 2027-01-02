/** Signing up must never change or remove an account that was there before, in either role. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

type User = { id: string; email: string; confirmed: boolean; user_metadata: Record<string, unknown> }

let db: ReturnType<typeof fakeSupabase>
let users: User[]
let failingTable: string | null
const deleteUser = jest.fn(async (id: string) => {
  users = users.filter((user) => user.id !== id)
  return { error: null }
})
const sendMail = jest.fn(async (..._a: any[]) => ({ data: { id: 'e1' }, error: null }))

/** The answers of Supabase Auth with e-mail confirmation on. */
const signUp = jest.fn(async ({ email, options }: any) => {
  const known = users.find((user) => user.email === email)
  if (known?.confirmed) return { data: { user: { id: 'made-up', identities: [], user_metadata: options.data } }, error: null }
  if (known) return { data: { user: { ...known, identities: [{}] } }, error: null }
  const user = { id: `u${users.length + 1}`, email, confirmed: false, user_metadata: options.data }
  users.push(user)
  db.tables.profiles.push({ id: user.id, role: null, email })
  return { data: { user: { ...user, identities: [{}] } }, error: null }
})

const from = (table: string) => {
  const query = db.client.from(table)
  if (table !== failingTable) return query
  const failed = { data: null, error: { message: 'baza ni dosegljiva' } }
  const broken: any = new Proxy({}, { get: (_, key) => key === 'then' ? (ok: any) => ok(failed) : () => broken })
  return broken
}

jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (t: string) => from(t), auth: { admin: { deleteUser: (id: string) => deleteUser(id) } } },
}))
jest.mock('@/lib/supabase/server', () => {
  const auth = { signUp: (a: any) => signUp(a), admin: { deleteUser: (id: string) => deleteUser(id) } }
  return { createClient: async () => ({ auth }), createAdminClient: () => ({ auth, from: (t: string) => from(t) }) }
})
jest.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://example.com' } }))
jest.mock('@/lib/rate-limit/with-rate-limit', () => ({ withRateLimit: (_l: unknown, handler: unknown) => handler }))
jest.mock('@/lib/rate-limit/limiters', () => ({ authLimiter: {} }))
jest.mock('@/lib/resend', () => ({
  getResendClient: () => ({ emails: { send: (...a: any[]) => sendMail(...a) } }),
  getDefaultFrom: () => 'LiftGO <test@example.com>',
  resolveEmailRecipients: (to: string) => ({ to }),
}))
jest.mock('@/lib/email/security', () => ({
  ...jest.requireActual('@/lib/email/security'),
  checkEmailRateLimit: async () => ({ allowed: true }),
}))
jest.mock('@/lib/email/email-logs', () => ({ writeEmailLog: jest.fn() }))
jest.mock('@/lib/onboarding/state-machine', () => ({ transitionOnboardingState: jest.fn() }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn() }))

import { POST as registerCustomer } from '@/app/api/registracija/route'
import { POST as registerCraftsman } from '@/app/api/registracija-mojster/route'

const EMAIL = 'oseba@example.com'
const request = (body: object) => ({ json: async () => body, headers: new Headers() })
const register = {
  narocnik: () => (registerCustomer as any)(request({
    fullName: 'Nekdo Drug', email: EMAIL, password: 'geslo-12345', phone: '+386 1', location_city: 'Koper',
    role: 'narocnik', tosAccepted: true, privacyAccepted: true,
  })) as Promise<Response>,
  obrtnik: () => (registerCraftsman as any)(request({
    firstName: 'Nekdo', lastName: 'Drug', email: EMAIL, phone: '+386 1', password: 'geslo-12345',
    companyName: 'Drugo d.o.o.', taxNumber: 'SI1', specialization: 'Elektrika', workArea: 'Koper', planSelected: 'start',
  })) as Promise<Response>,
}
const ROLES = ['narocnik', 'obrtnik'] as const

beforeEach(() => {
  jest.clearAllMocks()
  for (const level of ['error', 'log', 'warn'] as const) jest.spyOn(console, level).mockImplementation(() => {})
  failingTable = null
  users = []
  db = fakeSupabase({
    profiles: [], obrtnik_profiles: [], referrals: [],
    categories: [{ id: 'c1', slug: 'elektrika', name: 'Elektrika', is_active: true }],
  })
})
afterEach(() => jest.restoreAllMocks())

describe.each(ROLES)('sign-up as %s', (signsUp) => {
  const combinations = ROLES.flatMap((role) => [true, false].map((confirmed) => [role, confirmed] as const))

  it.each(combinations)('leaves the account of a %s alone (confirmed: %s)', async (role, confirmed) => {
    users = [{ id: 'first', email: EMAIL, confirmed, user_metadata: { signup_id: 'of-the-first-sign-up' } }]
    db.tables.profiles.push({ id: 'first', role, full_name: 'Prvi Lastnik', phone: '040', location_city: 'Kranj', email: EMAIL })
    const before = JSON.stringify(db.tables)

    expect((await register[signsUp]()).status).toBe(409)
    expect(JSON.stringify(db.tables)).toBe(before)
    expect(db.writes).toEqual([])
    expect(users).toHaveLength(1)
    expect(deleteUser).not.toHaveBeenCalled()
    expect(sendMail).not.toHaveBeenCalled()
  })

  it.each([true, false])('does not remove an existing account when the database fails (confirmed: %s)', async (confirmed) => {
    users = [{ id: 'first', email: EMAIL, confirmed, user_metadata: {} }]
    failingTable = 'profiles'
    expect((await register[signsUp]()).status).toBe(409)
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('removes only the account it has just created when the profile cannot be saved', async () => {
    failingTable = 'profiles'
    users = [{ id: 'other', email: 'druga@example.com', confirmed: false, user_metadata: {} }]
    expect((await register[signsUp]()).status).toBe(500)
    expect(deleteUser).toHaveBeenCalledTimes(1)
    expect(users.map((user) => user.id)).toEqual(['other'])
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('creates a new account and then sends one e-mail', async () => {
    expect((await register[signsUp]()).ok).toBe(true)
    expect(db.tables.profiles).toEqual([expect.objectContaining({ id: 'u1', role: signsUp })])
    expect(sendMail).toHaveBeenCalledTimes(1)
  })
})

it('lets only one of several simultaneous sign-ups with the same address write', async () => {
  const answers = await Promise.all([register.narocnik(), register.obrtnik(), register.narocnik(), register.obrtnik()])
  expect(answers.filter((answer) => answer.ok)).toHaveLength(1)
  expect(answers.filter((answer) => answer.status === 409)).toHaveLength(3)
  expect(users).toHaveLength(1)
  expect(deleteUser).not.toHaveBeenCalled()
})
