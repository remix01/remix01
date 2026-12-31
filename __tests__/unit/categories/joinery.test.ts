/** @jest-environment node */
/** The joinery category stays out of sight until an administrator switches it on. */
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'

type Row = Record<string, unknown>
let categories: Row[] = []
const mockFrom = () => {
  let rows = categories
  const query: any = {
    select: () => query,
    order: () => query,
    eq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] === value); return query },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (result: unknown) => void) => resolve({ data: rows, error: null }),
  }
  return query
}
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: () => mockFrom() } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: () => mockFrom() }), createPublicClient: () => ({ from: () => mockFrom() }) }))

import { resolveCategory } from '@/lib/categories/resolve'
import { replacementCategorySlug } from '@/lib/categories/retired'
import { getActiveCategoriesPublic } from '@/lib/dal/categories'
import { signUpSpecializations } from '@/lib/registration/specializations'
import { resolveCategorySlugOrFallback } from '@/lib/seo/directory-routing'
import { slugify } from '@/lib/utils/slugify'

const seed = (is_active: boolean) => {
  categories = [
    { id: 'joinery', name: 'Mizarstvo', slug: 'mizarstvo', is_active },
    { id: 'carpentry', name: 'Tesarstvo', slug: 'tesarstvo', is_active: true },
    { id: 'other', name: 'Vzdrževanje & popravila', slug: 'vzdrzevanje-popravila', is_active: true },
  ]
}

it('while off: not listed, no page, and an inquiry waits for an administrator', async () => {
  seed(false)
  expect((await getActiveCategoriesPublic()).map(({ slug }) => slug)).not.toContain('mizarstvo')
  expect(await resolveCategorySlugOrFallback('mizarstvo')).toBeNull()
  expect(await resolveCategory('Mizarstvo')).toEqual({ id: 'other', autoAssigned: true })
})

it('once on: listed, has a page, and inquiries get it', async () => {
  seed(true)
  expect((await getActiveCategoriesPublic()).map(({ slug }) => slug)).toContain('mizarstvo')
  expect(await resolveCategorySlugOrFallback('mizarstvo')).toMatchObject({ id: 'joinery' })
  expect(await resolveCategory(' mizarstvo ')).toEqual({ id: 'joinery', autoAssigned: false })
  expect(await resolveCategory('Tesarstvo')).toEqual({ id: 'carpentry', autoAssigned: false })
})

it('sign-up offers joinery with metalwork while off, and each on its own once on', async () => {
  const others = ['Okna, vrata & senčila', 'Zaključna dela', 'Poslovne storitve']
  seed(false)
  expect(signUpSpecializations(await getActiveCategoriesPublic()))
    .toEqual(['Tesarstvo', 'Vzdrževanje & popravila', 'Mizarstvo & kovinarstvo', ...others])
  seed(true)
  expect(signUpSpecializations(await getActiveCategoriesPublic()))
    .toEqual(['Mizarstvo', 'Tesarstvo', 'Vzdrževanje & popravila', 'Kovinarstvo', ...others])
})

it('the migration adds it switched off, with the slug of its name, and changes no other row', () => {
  const folder = join(process.cwd(), 'supabase/migrations')
  const sql = readFileSync(join(folder, readdirSync(folder).find((file) => file.endsWith('_joinery_category.sql'))!), 'utf8')
  const code = sql.replace(/^--.*$/gm, '')
  expect(code).toMatch(/'Mizarstvo', 'mizarstvo'/)
  expect(slugify('Mizarstvo')).toBe('mizarstvo')
  expect(replacementCategorySlug('Mizarstvo')).toBeNull()
  expect(code).toMatch(/\bfalse, 11\b/)
  expect(code).toMatch(/ON CONFLICT DO NOTHING/)
  expect(code).not.toMatch(/\b(update|delete|alter|drop)\b/i)
})
