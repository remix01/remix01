/** @jest-environment node */
/** Unknown services go to the catch-all category, and an administrator moves them on from there. */
import { readFileSync } from 'fs'
import { join } from 'path'

type Row = Record<string, any>
const seed = (): Record<string, Row[]> => ({
  categories: [
    { id: 'c-voda', slug: 'vodovodna-dela', name: 'Vodovodna dela', is_active: true, sort_order: 1 },
    { id: 'c-staro', slug: 'staro', name: 'Staro', is_active: false, sort_order: 2 },
    { id: 'c-vse', slug: 'vzdrzevanje-popravila', name: 'Vzdrževanje & popravila', is_active: true, sort_order: 3 },
  ],
  povprasevanja: [],
  profiles: [{ id: 'm1', email: 'mojster@example.com' }],
})
let db = seed()
const inserts: Array<{ table: string; row: Row }> = []

// Applies the filters used here, the way the database does without RLS
const mockFrom = (table: string) => {
  const filters: Array<(row: Row) => boolean> = []
  let update: Row | null = null
  let inserted: Row | null = null
  const run = () => {
    if (inserted) return [inserted]
    const rows = (db[table] ?? []).filter((row) => filters.every((f) => f(row)))
    if (update) rows.forEach((row) => Object.assign(row, update))
    return rows
  }
  const one = async () => ({ data: run()[0] ?? null, error: null })
  const query: any = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => void) => { const data = run(); resolve({ data, count: data.length, error: null }) }
      if (prop === 'single' || prop === 'maybeSingle') return one
      if (prop === 'insert') return (row: Row) => { inserts.push({ table, row }); inserted = { id: 'p1', ...row }; return query }
      if (prop === 'update') return (row: Row) => { update = row; return query }
      if (prop === 'eq') return (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query }
      if (prop === 'in') return (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query }
      if (prop === 'or') return (text: string) => {
        const parts = text.split(',').map((part) => part.split('.eq.'))
        filters.push((row) => parts.some(([key, value]) => String(row[key]) === value))
        return query
      }
      return () => query
    },
  })
  return query
}
const mockUser = { data: { user: { id: 'u1', email: 'stranka@example.com' } }, error: null }
const mockPush = jest.fn(async (..._a: any[]) => ({ sent: 1 }))
const mockMatch = jest.fn(async (..._a: any[]) => ({ matches: [{ partnerId: 'm1' }] }))
const mockEnqueue = jest.fn(async (..._a: any[]) => {})
const mockRequireAdmin = jest.fn()
const mockLog = jest.fn()
const mockRedirect = jest.fn()

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockFrom(t) }, logAction: (...a: any[]) => mockLog(...a) }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: (t: string) => mockFrom(t), auth: { getUser: async () => mockUser } }) }))
jest.mock('@/lib/admin-auth', () => ({ requireAdmin: () => mockRequireAdmin() }))
jest.mock('@/lib/csrf/with-csrf', () => ({ withCsrf: (h: unknown) => h }))
jest.mock('@/lib/rate-limit/with-rate-limit', () => ({ withRateLimit: (_l: unknown, h: unknown) => h }))
jest.mock('@/lib/rate-limit/limiters', () => ({ inquiryLimiter: {} }))
jest.mock('@/lib/dal/locations', () => ({ getOrCreateLocation: async (c: string) => c }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: async () => null }))
jest.mock('@/lib/agents/matching/smartMatchingAgent', () => ({ matchPartnersForRequest: (...a: any[]) => mockMatch(...a) }))
jest.mock('@/lib/push-notifications', () => ({ sendPushToObrtnikiByCategory: (...a: any[]) => mockPush(...a) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: async () => {} }))
jest.mock('@/lib/jobs/queue', () => ({ enqueue: (...a: any[]) => mockEnqueue(...a) }))
jest.mock('@/lib/analytics/funnel', () => ({ trackFunnelEvent: () => {}, FUNNEL_EVENTS: {} }))
jest.mock('@/lib/email/email-logs', () => ({ writeEmailLog: async () => {} }))
jest.mock('@/lib/resend', () => ({ getResendClient: () => null }))
jest.mock('@/lib/email/security', () => ({
  ...jest.requireActual('@/lib/email/security'),
  checkEmailRateLimit: async () => ({ allowed: true }),
}))
// These two modules have timers that keep jest running
jest.mock('@/lib/agent/guardrails', () => ({ runGuardrails: async () => {} }))
jest.mock('@/lib/observability/agentLogger', () => ({ agentLogger: { log: () => {} } }))
jest.mock('uuid', () => ({ v4: () => 'id' })) // ESM only, jest does not parse it
jest.mock('@/lib/agents/base/MessageBus', () => ({ messageBus: { send: async () => {} }, MessageBus: class {} }))
jest.mock('@/lib/onboarding/state-machine', () => ({ transitionOnboardingState: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('next/navigation', () => ({ redirect: (to: string) => mockRedirect(to), useRouter: () => ({ refresh: () => {}, back: () => {} }) }))
jest.mock('@/components/admin/DodajPovprasevanjeModal', () => ({ DodajPovprasevanjeModal: () => null }))
jest.mock('@/components/admin/PovprasevanjeEditForm', () => ({ PovprasevanjeEditForm: () => null }))

import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import { POST as signedIn } from '@/app/api/povprasevanje/route'
import { POST as publicApi } from '@/app/api/povprasevanje/public/route'
import { dodeliKategorijo, getAdminPovprasevanja, getAktivneKategorije } from '@/app/admin/actions'
import DetailPage from '@/app/admin/povprasevanja/[id]/page'
import ListPage from '@/app/admin/povprasevanja/page'
import { createPovprasevanje } from '@/lib/dal/povprasevanja'
import { InquiryAgent } from '@/lib/agents/inquiry-agent/InquiryAgent'
import { PRIVACY_POLICY } from '@/lib/privacy-policy'

const post = async (handler: any, body: Row) => {
  const res = await handler(new NextRequest('http://localhost/api/povprasevanje', {
    method: 'POST',
    headers: { 'x-vercel-id': 'test' },
    body: JSON.stringify(body),
  }))
  return { status: res.status, body: await res.json() }
}
const saved = () => inserts.find(({ table }) => table === 'povprasevanja')?.row

beforeEach(() => {
  db = seed()
  inserts.length = 0
  jest.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1' })
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

const ways: Array<[string, (service: string) => Promise<{ status: number; body: any }>]> = [
  ['public API', (storitev) => post(publicApi, { storitev, lokacija: 'Ljubljana', opis: 'Popravilo', stranka_email: 'stranka@example.com', stranka_telefon: '040111222' })],
  ['signed-in form', (title) => post(signedIn, { title, location_city: 'Ljubljana', description: 'Popravilo' })],
  ['inquiry agent', async (categoryName) => {
    const body = await (new InquiryAgent() as any).createInquiry({ title: categoryName, description: 'x', categoryName }, 'u1', 's1', 'k1')
    return { status: body.success ? 200 : 500, body }
  }],
]

it('keeps the privacy policy in force with a guest inquiry, and no IP address', async () => {
  await ways[0][1]('Vodovodna dela')
  expect(saved()).toMatchObject({ privacy_policy_version: PRIVACY_POLICY.version, privacy_policy_hash: PRIVACY_POLICY.hash })
  expect(Date.now() - Date.parse(saved()!.privacy_policy_at as string)).toBeLessThan(60_000)
  expect(Object.keys(saved()!).filter((column) => /(^|_)ip(_|$)/.test(column))).toEqual([])
})

describe.each(ways)('%s', (_way, submit) => {
  it.each(['Kovaška dela', 'test123', 'Pušča pipa, nujno!!', 'Staro', '%%%'])('puts "%s" in the catch-all category', async (service) => {
    expect((await submit(service)).status).toBeLessThan(300)
    expect(saved()).toMatchObject({ title: service, category_id: 'c-vse', category_auto_assigned: true })
    expect(inserts.filter(({ table }) => table === 'categories')).toEqual([])
  })

  it.each(['Vodovodna dela', '  vodovodna  DELA '])('finds "%s"', async (service) => {
    expect((await submit(service)).status).toBeLessThan(300)
    expect(saved()!.category_id).toBe('c-voda')
    expect(saved()).not.toHaveProperty('category_auto_assigned') // the column defaults to false
  })

  it('fails without saving or creating anything when the catch-all category is missing', async () => {
    db.categories = db.categories.filter(({ id }) => id !== 'c-vse')
    const { status, body } = await submit('Kovaška dela')
    expect(status).toBe(500)
    expect(body.error).toBeTruthy()
    expect(inserts.filter(({ table }) => table !== 'locations')).toEqual([])
  })
})

it.each<[string, () => Promise<unknown>]>([
  ['signed-in form', () => post(signedIn, { title: 'Popravilo ograje', categoryName: 'Kovaška dela', location_city: 'Kranj' })],
  ['inquiry agent', () => (new InquiryAgent() as any).createInquiry({ title: 'Popravilo ograje', description: 'x', categoryName: 'Kovaška dela' }, 'u1', 's1', 'k1')],
  ['data layer', () => createPovprasevanje({ title: 'Popravilo ograje', location_city: 'Kranj' } as any, { categoryName: 'Kovaška dela' })],
])('%s keeps a category typed apart from the title', async (_way, submit) => {
  await submit()
  expect(saved()).toMatchObject({ category_id: 'c-vse', category_auto_assigned: true, admin_opomba: 'Naročnik je vpisal kategorijo: Kovaška dela' })
})

describe('administrator', () => {
  const inquiry = (id: string, row: Row = {}) => ({
    id, title: `Naslov ${id}`, description: 'x', location_city: 'Kranj', budget_max: null, status: 'odprto',
    category_id: 'c-vse', category_auto_assigned: false, created_at: '2026-12-27', ...row,
  })
  const row = (id: string) => db.povprasevanja.find((p) => p.id === id)!
  beforeEach(() => {
    db.povprasevanja = [
      inquiry('flagged', { category_auto_assigned: true }), inquiry('chosen'),
      inquiry('sorted', { category_id: 'c-voda' }), inquiry('old', { category_id: null, status: 'preklicano' }),
      inquiry('closed', { category_auto_assigned: true, status: 'preklicano' }),
    ]
  })

  it('filters open inquiries that need a category', async () => {
    const ids = async (filter?: string) => (await getAdminPovprasevanja('', filter)).items.map(({ id }) => id)
    expect(await ids('za_razporediti')).toEqual(['flagged', 'chosen'])
    expect(await ids()).toEqual(['flagged', 'chosen', 'sorted', 'old', 'closed'])
    expect(await ids('preklicano')).toEqual(['old', 'closed'])
  })

  it('sees the filter, and the button only where a category is needed', async () => {
    const html = renderToStaticMarkup(await ListPage({ searchParams: Promise.resolve({}) }))
    expect(html).toContain('<option value="za_razporediti">Za razporediti</option>')
    expect(html.match(/Dodeli kategorijo/g)).toHaveLength(2)
    expect(html).toContain('<option value="c-voda">Vodovodna dela</option>')
    expect(html).not.toContain('<option value="c-vse">')
    expect(html).not.toContain('Staro')
  })

  it('is offered active categories only', async () => {
    expect((await getAktivneKategorije()).map(({ id }) => id)).toEqual(['c-voda', 'c-vse'])
  })

  it('assigns a category and the craftsmen are told', async () => {
    expect(await dodeliKategorijo('flagged', 'c-voda')).toEqual({ success: true })
    expect(row('flagged')).toMatchObject({ category_id: 'c-voda', category_auto_assigned: false })
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'c-voda' }))
    expect(mockMatch).toHaveBeenCalledWith({ requestId: 'flagged' })
    expect(mockEnqueue.mock.calls.map(([, mail, options]) => [mail.to, mail.category, options?.delay ?? 0])).toEqual([
      ['mojster@example.com', 'Vodovodna dela', 0],
      ['mojster@example.com', 'Vodovodna dela', 86400],
      ['mojster@example.com', 'Vodovodna dela', 172800],
    ])
    expect(mockLog).toHaveBeenCalledWith('admin-1', 'INQUIRY_CATEGORY_ASSIGNED', 'povprasevanja', 'flagged', undefined, { category_id: 'c-voda' })
  })

  it('tells them once when the button is clicked twice', async () => {
    const results = await Promise.all([dodeliKategorijo('flagged', 'c-voda'), dodeliKategorijo('flagged', 'c-voda')])
    expect(results.filter(({ success }) => success)).toHaveLength(1)
    expect(mockMatch).toHaveBeenCalledTimes(1)
  })

  it('tells nobody about an inquiry that is no longer open', async () => {
    row('chosen').status = 'preklicano'
    expect(await dodeliKategorijo('chosen', 'c-voda')).toEqual({ success: true })
    expect(row('chosen').category_id).toBe('c-voda')
    for (const send of [mockPush, mockMatch, mockEnqueue]) expect(send).not.toHaveBeenCalled()
  })

  it('keeps the assignment when telling the craftsmen fails', async () => {
    mockMatch.mockRejectedValueOnce(new Error('down'))
    expect(await dodeliKategorijo('flagged', 'c-voda')).toEqual({ success: true })
    expect(row('flagged').category_id).toBe('c-voda')
  })

  it.each([['flagged', 'c-staro'], ['flagged', 'c-vse'], ['flagged', 'missing'], ['sorted', 'c-voda']])('cannot move %s to %s', async (id, categoryId) => {
    const before = { ...row(id) }
    expect((await dodeliKategorijo(id, categoryId)).success).toBe(false)
    expect(row(id)).toEqual(before)
    expect(mockMatch).not.toHaveBeenCalled()
  })

  it('opens an inquiry instead of going back to the list', async () => {
    const page: any = await DetailPage({ params: Promise.resolve({ id: 'chosen' }) })
    expect(page.props.data.id).toBe('chosen')
    expect(mockRedirect).not.toHaveBeenCalled()
  })
})

it('the migration adds the column as false for existing inquiries and deletes nothing', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261227120000_category_auto_assigned.sql'), 'utf8')
  expect(sql).toMatch(/ALTER TABLE public\.povprasevanja\s+ADD COLUMN IF NOT EXISTS category_auto_assigned boolean NOT NULL DEFAULT false;/)
  expect(sql).not.toMatch(/\b(delete|drop|truncate|update)\b/i)
})
