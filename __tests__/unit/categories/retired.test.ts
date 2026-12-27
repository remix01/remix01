/** @jest-environment node */
/** Merged duplicate categories: inquiries, lists and the database rule behind them. */
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

type Row = Record<string, any>
const category = (slug: string, name: string, is_active = true) => ({ id: slug, slug, name, is_active, sort_order: 1 })
const seed = () => [
  category('streha', 'Streha', false), category('selitve', 'Selitve', false),
  category('ogrevanje', 'Ogrevanje', false), category('klimatizacija', 'Klimatizacija', false),
  category('stresna-dela', 'Strešna dela'), category('selitev', 'Selitvene storitve'),
  category('ogrevanje-klima', 'Ogrevanje in klimatizacija'),
]
let categories: Row[] = seed()
let craftsmen: Row[] = []
const inserts: Array<{ table: string; row: Row }> = []

// Applies eq and ilike to `categories`, the way the database does without RLS.
const mockFrom = (table: string) => {
  let rows: Row[] = table === 'categories' ? categories : table === 'obrtnik_profiles' ? craftsmen : []
  let inserted: Row | null = null
  const one = async () => ({ data: inserted ?? rows[0] ?? null, error: null })
  const query: any = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => void) => resolve({ data: rows, error: null })
      if (prop === 'single' || prop === 'maybeSingle') return one
      if (prop === 'insert') return (row: Row) => {
        inserts.push({ table, row })
        inserted = { id: 'new', title: 'x', status: 'odprto', ...row }
        return query
      }
      if (table === 'categories' && prop === 'eq') return (key: string, value: unknown) => { rows = rows.filter((r) => r[key] === value); return query }
      if (table === 'categories' && prop === 'ilike') return (key: string, value: string) => { rows = rows.filter((r) => r[key].toLowerCase() === value.toLowerCase()); return query }
      return () => query
    },
  })
  return query
}
const mockClient = { from: (table: string) => mockFrom(table), auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) } }

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => mockFrom(t) } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => mockClient, createPublicClient: () => mockClient }))
jest.mock('@/lib/utils/rateLimiter', () => ({
  checkUserRateLimit: async () => ({ allowed: true }),
  checkIpRateLimit: async () => ({ allowed: true }),
}))
jest.mock('@/lib/analytics/segmentInternal', () => ({ trackInternalMetric: () => {} }))
jest.mock('@/lib/google/geocoding', () => ({ geocodeLocation: async () => null }))
jest.mock('@/lib/agents/matching/smartMatchingAgent', () => ({ matchPartnersForRequest: async () => ({ matches: [] }) }))
jest.mock('@/lib/push-notifications', () => ({ sendPushToObrtnikiByCategory: async () => ({ sent: 0 }) }))
jest.mock('@/lib/analytics/funnel', () => ({ trackFunnelEvent: () => {}, FUNNEL_EVENTS: {} }))
jest.mock('@/lib/email/email-logs', () => ({ writeEmailLog: async () => {} }))
jest.mock('@/lib/resend', () => ({
  getResendClient: () => ({ emails: { send: async () => ({ data: { id: 'mail' }, error: null }) } }),
  getDefaultFrom: () => 'x@example.com',
  resolveEmailRecipients: (to: string) => ({ to }),
}))
jest.mock('@/lib/email/security', () => ({
  ...jest.requireActual('@/lib/email/security'),
  checkEmailRateLimit: async () => ({ allowed: true }),
}))
// These two modules have timers that keep jest running
jest.mock('@/lib/agent/guardrails', () => ({ runGuardrails: async () => {} }))
jest.mock('@/lib/observability/agentLogger', () => ({ agentLogger: { log: () => {} } }))
jest.mock('uuid', () => ({ v4: () => 'id' })) // ESM only, jest does not parse it
jest.mock('@/lib/agents/base/MessageBus', () => ({ messageBus: {}, MessageBus: class {} }))
jest.mock('@/lib/blog', () => ({ getAllPosts: async () => [] }))

import { NextRequest } from 'next/server'
import { POST as submitForm } from '@/app/api/povprasevanje/public/route'
import sitemap from '@/app/sitemap'
import { InquiryAgent } from '@/lib/agents/inquiry-agent/InquiryAgent'
import { GUIDED_FLOWS } from '@/lib/ai/guided-flows'
import { RETIRED_CATEGORIES, replacementCategorySlug } from '@/lib/categories/retired'
import { getActiveCategoriesPublic, getCategoryBySlugPublic, getOrCreateCategory } from '@/lib/dal/categories'
import { getActiveSpecialnosti, getObrtnikiById, listVerifiedObrtniki } from '@/lib/dal/obrtniki'
import { getPublicObrtnikProfile, listVerifiedObrtnikiWithFilters } from '@/lib/dal/partners'
import { partnerService } from '@/lib/services/partnerService'

const pairs = Object.entries(RETIRED_CATEGORIES)
const names: Array<[string, string]> = [
  ['Streha', 'stresna-dela'], ['Selitve', 'selitev'], ['Ogrevanje', 'ogrevanje-klima'], ['Klimatizacija', 'ogrevanje-klima'],
  ['streha', 'stresna-dela'], [' KLIMATIZACIJA ', 'ogrevanje-klima'],
]
const created = () => inserts.filter(({ table }) => table === 'categories')

beforeEach(() => {
  categories = seed()
  craftsmen = []
  inserts.length = 0
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('names of retired categories', () => {
  const viaForm = async (storitev: string) => {
    const res = await submitForm(new NextRequest('http://localhost/api/povprasevanje/public', {
      method: 'POST',
      headers: { 'x-vercel-id': 'test' },
      body: JSON.stringify({ storitev, lokacija: 'Ljubljana', opis: 'Popravilo v hiši', stranka_email: 'stranka@example.com', stranka_telefon: '040111222' }),
    }))
    expect(res.status).toBeLessThan(300)
    return inserts.find(({ table }) => table === 'povprasevanja')!.row.category_id
  }
  const viaAgent = (name: string) => (new InquiryAgent() as any).getOrCreateCategoryFromName(name)
  const ways: Array<[string, (name: string) => Promise<string | null>]> = [
    ['public form', viaForm], ['signed-in form', (name) => getOrCreateCategory(name, 'u1')], ['inquiry agent', viaAgent],
  ]

  describe.each(ways)('%s', (_way, resolve) => {
    it.each(names)('"%s" becomes %s and creates nothing', async (name, slug) => {
      expect(await resolve(name)).toBe(slug)
      expect(created()).toEqual([])
    })

    it('creates nothing even when the replacement is missing', async () => {
      categories = categories.filter(({ slug }) => slug !== 'stresna-dela')
      await resolve('Streha').catch(() => null)
      expect(created()).toEqual([])
    })

    it('still finds other categories by name', async () => {
      expect(await resolve('Strešna dela')).toBe('stresna-dela')
      expect(created()).toEqual([])
    })
  })

  it('leaves other names alone', () => {
    for (const name of ['Strešna dela', 'Drugo', 'constructor', '']) expect(replacementCategorySlug(name)).toBeNull()
  })

  it('are not values in the guided flows, whose labels stay the same', () => {
    const options = GUIDED_FLOWS.flatMap(({ steps }) => steps).flatMap(({ options }) => options ?? [])
    expect(options.filter(({ value }) => value in RETIRED_CATEGORIES)).toEqual([])
    expect(options.find(({ label }) => label === 'Streha / fasada')?.value).toBe('stresna-dela')
    expect(options.find(({ label }) => label === 'Ogrevanje / HVAC')?.value).toBe('ogrevanje-klima')
  })
})

describe('retired categories are not shown', () => {
  const kept = ['ogrevanje-klima', 'selitev', 'stresna-dela']

  it('in category lists and category pages', async () => {
    expect((await getActiveCategoriesPublic()).map(({ slug }) => slug).sort()).toEqual(kept)
    expect((await getActiveSpecialnosti()).map(({ slug }) => slug).sort()).toEqual(kept)
    expect(await getCategoryBySlugPublic('streha')).toBeNull()
  })

  it('in the sitemap', async () => {
    const paths = (await sitemap()).map(({ url }) => new URL(url).pathname.split('/')[1])
    expect(paths.length).toBeGreaterThan(100)
    expect(paths.filter((slug) => slug in RETIRED_CATEGORIES)).toEqual([])
  })

  it('on craftsmen who still have the old link', async () => {
    const [old, current] = ['klimatizacija', 'ogrevanje-klima'].map((slug) => categories.find((c) => c.slug === slug)!)
    craftsmen = [{ id: 'm1', business_name: 'M', profiles: { full_name: 'M M' }, obrtnik_categories: [old, current].map((c) => ({ categories: c, category: c })) }]
    const slugs = (person: any) => person.categories.map((c: Row) => c.slug)

    expect(slugs((await listVerifiedObrtniki())[0])).toEqual(['ogrevanje-klima'])
    expect(slugs(await getObrtnikiById('m1'))).toEqual(['ogrevanje-klima'])
    expect(slugs((await listVerifiedObrtnikiWithFilters())[0])).toEqual(['ogrevanje-klima'])
    expect(slugs(await getPublicObrtnikProfile('m1'))).toEqual(['ogrevanje-klima'])
    expect((await partnerService.getObrtniki())[0].specialnosti).toEqual(['Ogrevanje in klimatizacija'])
  })
})

describe('migrations', () => {
  const folder = join(process.cwd(), 'supabase/migrations')
  const files = readdirSync(folder).sort()
  const sql = files.map((file) => readFileSync(join(folder, file), 'utf8')).join('\n')

  it('switches off the same categories as the code, and deletes none', () => {
    const merge = readFileSync(join(folder, files.find((file) => file.endsWith('_merge_duplicate_categories.sql'))!), 'utf8')
    expect([...merge.matchAll(/^ {2}\('([a-z-]+)', '([a-z-]+)'\)/gm)].map(([, from, to]) => [from, to])).toEqual(pairs)
    expect(merge).not.toMatch(/\b(delete|truncate|drop table)\b/i)
  })

  it('lets everyone read active categories only; all of them only the admin', () => {
    expect(sql).toMatch(/ALTER TABLE "public"\."categories" ENABLE ROW LEVEL SECURITY/)
    expect(sql).not.toMatch(/ALTER TABLE \S*\bcategories"? DISABLE ROW LEVEL SECURITY/i)
    const policies = sql.match(/CREATE POLICY [^;]*? ON (?:"?public"?\.)?"?categories"?\s[^;]*;/gi)
    expect(policies).toEqual([
      'CREATE POLICY "Admin can manage categories" ON "public"."categories" USING ("public"."is_admin"());',
      'CREATE POLICY "Anyone can read active categories" ON "public"."categories" FOR SELECT USING (("is_active" = true));',
    ])
  })
})
