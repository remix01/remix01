import { NextRequest } from 'next/server'

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const EMAIL = 'Ana.Novak@example.com'
const DAY = 24 * 60 * 60 * 1000

let rows: Record<string, any> = {}
let role: string | null = 'narocnik'
let beforeUpdate = () => {}

jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: () => {
      let patch: any = null
      let id = ''
      let onlyUnlinked = false
      const query: any = {
        select: () => query,
        update: (values: any) => { patch = values; return query },
        eq: (_: string, value: string) => { id = value; return query },
        is: () => { onlyUnlinked = true; return query },
        maybeSingle: async () => {
          if (patch) {
            beforeUpdate()
            if (!rows[id] || (onlyUnlinked && rows[id].narocnik_id)) return { data: null, error: null }
            Object.assign(rows[id], patch)
          }
          return { data: rows[id] ? { ...rows[id] } : null, error: null }
        },
      }
      return query
    },
  },
}))
jest.mock('@/lib/auth/profiles', () => ({
  getProfileByUserId: async () => (role ? { role } : null),
  ensureCustomerProfile: async () => ({ role: role ?? 'narocnik' }),
}))

import { GET } from '@/app/api/v1/guest-inquiry/route'
import { claimGuestInquiry, getGuestClaim, maskEmail } from '@/lib/guest-inquiry/claim'
import { createGuestToken } from '@/lib/guest-inquiry/link'

const account = (id: string, email: string) => ({ id, email, user_metadata: {} })
const guest = account('u1', 'ana.novak@example.com')
const token = (issued = new Date(), id = ID, email = EMAIL) => createGuestToken(id, email, issued)

beforeEach(() => {
  rows = {
    [ID]: { id: ID, title: 'Pipa pušča', narocnik_id: null, stranka_email: EMAIL },
    [OTHER]: { id: OTHER, title: 'Streha', narocnik_id: null, stranka_email: EMAIL },
  }
  role = 'narocnik'
  beforeUpdate = () => {}
})

describe('link', () => {
  it('works for 30 days', async () => {
    expect((await getGuestClaim(token(new Date(Date.now() - 29 * DAY)), null)).state).toBe('sign_in')
    expect((await getGuestClaim(token(new Date(Date.now() - 31 * DAY)), null)).state).toBe('invalid')
  })

  it('opens only its own inquiry, even when another has the same address', async () => {
    const forged = token().replace(ID, OTHER)
    expect((await getGuestClaim(forged, guest)).state).toBe('invalid')
    expect(await claimGuestInquiry(forged, guest)).toBeNull()
    expect(rows[OTHER].narocnik_id).toBeNull()
  })

  it('cannot be extended or altered', async () => {
    const [id, expires, signature] = token().split('.')
    for (const bad of [`${id}.${Number(expires) + 1}.${signature}`, `${id}.${expires}.${'A'.repeat(43)}`, `${id}.${expires}.x`, `${id}.${expires}`, `${token()}.x`, 'x', '', null]) {
      expect((await getGuestClaim(bad, guest)).state).toBe('invalid')
    }
  })

  it('stops working when the address on the inquiry changes', async () => {
    const link = token()
    rows[ID].stranka_email = 'drug@example.com'
    expect((await getGuestClaim(link, guest)).state).toBe('invalid')
  })
})

describe('linking to an account', () => {
  it('gives the inquiry to the account with the same address', async () => {
    expect((await getGuestClaim(token(), guest)).state).toBe('ready')
    expect(await claimGuestInquiry(token(), guest)).toBe(ID)
    expect(rows[ID].narocnik_id).toBe('u1')
    expect(rows[OTHER].narocnik_id).toBeNull()
  })

  it('works for a new account that has no profile yet', async () => {
    role = null
    expect(await claimGuestInquiry(token(), guest)).toBe(ID)
  })

  it('refuses another address', async () => {
    const other = account('u2', 'drug@example.com')
    expect((await getGuestClaim(token(), other)).state).toBe('wrong_account')
    expect(await claimGuestInquiry(token(), other)).toBeNull()
    expect(rows[ID].narocnik_id).toBeNull()
  })

  it.each(['obrtnik', 'admin'])('refuses an account with the role %s', async (value) => {
    role = value
    expect((await getGuestClaim(token(), guest)).state).toBe('not_customer')
    expect(await claimGuestInquiry(token(), guest)).toBeNull()
    expect(rows[ID].narocnik_id).toBeNull()
  })

  it('never takes the inquiry from an account that already has it', async () => {
    rows[ID].narocnik_id = 'u9'
    expect(await getGuestClaim(token(), guest)).toEqual({ state: 'linked', inquiryId: ID, mine: false })
    expect(await claimGuestInquiry(token(), guest)).toBeNull()
    expect(rows[ID].narocnik_id).toBe('u9')
  })

  it('lets one of two simultaneous requests win', async () => {
    beforeUpdate = () => { rows[ID].narocnik_id = 'u9' }
    expect(await claimGuestInquiry(token(), guest)).toBeNull()
    expect(rows[ID].narocnik_id).toBe('u9')
  })

  it('can be repeated by the same account', async () => {
    await claimGuestInquiry(token(), guest)
    expect(await claimGuestInquiry(token(), guest)).toBe(ID)
  })
})

describe('opening the link', () => {
  const open = (t: string) => GET(new NextRequest(`https://liftgo.net/api/v1/guest-inquiry?t=${encodeURIComponent(t)}`))

  it('moves the token to a protected cookie and changes nothing', async () => {
    const link = token()
    const response = await open(link)
    expect(response.headers.get('location')).toBe('https://liftgo.net/prevzem-povprasevanja')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const cookie = response.headers.get('set-cookie')!
    expect(cookie).toContain(`liftgo-guest-inquiry=${link}`)
    for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=lax/i, /Path=\/prevzem-povprasevanja/]) expect(cookie).toMatch(flag)
    expect(rows[ID].narocnik_id).toBeNull()
  })

  it('drops an earlier cookie when the new link has expired', async () => {
    expect((await open(token(new Date(Date.now() - 31 * DAY)))).headers.get('set-cookie')).toMatch(/liftgo-guest-inquiry=;.*Max-Age=0/)
  })
})

it('hides the address on the page', () => expect(maskEmail(EMAIL)).toBe('A***@example.com'))
