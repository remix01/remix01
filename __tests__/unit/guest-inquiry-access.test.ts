import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { NextRequest } from 'next/server'

const getUser = jest.fn()
jest.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: { getUser },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'narocnik' } }) }) }) }),
  }),
}))
jest.mock('@/lib/supabase-admin', () => {
  const query: any = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null }) }
  return { supabaseAdmin: { from: () => query } }
})
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
jest.mock('@/app/(narocnik)/layout', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/navbar', () => ({ Navbar: () => null }))
jest.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://liftgo.net' } }))

import { proxy } from '@/proxy'
import InquiryLayout from '@/app/(public)/novo-povprasevanje/layout'
import NarocnikLayout from '@/app/(narocnik)/layout'
import { Navbar } from '@/components/navbar'
import { buildOAuthCallbackUrl, getSafeNextPath } from '@/lib/auth/oauth'

const location = async (path: string) =>
  (await proxy(new NextRequest(`https://liftgo.net${path}`))).headers.get('location')?.replace('https://liftgo.net', '') ?? null

const signIn = (user: { id: string } | null) => getUser.mockResolvedValue({ data: { user }, error: null })

describe('guest', () => {
  beforeEach(() => signIn(null))

  it('opens the inquiry form', async () => {
    expect(await location('/novo-povprasevanje')).toBeNull()
    const page: any = await InquiryLayout({ children: 'form' })
    expect(page.props.children.map((child: any) => child.type)).toEqual([Navbar, 'main'])
    expect(page.props.children[1].props.children).toBe('form')
  })

  it('does not find the form under the layout that requires sign-in', () => {
    expect(existsSync(join(process.cwd(), 'app/(narocnik)/novo-povprasevanje/page.tsx'))).toBe(false)
  })

  it.each(['/dashboard', '/profil', '/povprasevanja', '/obvestila'])('is sent from %s to sign-in', async (path) => {
    expect(await location(path)).toBe(`/prijava?redirect=${path}`)
  })

  it('is sent from /admin to sign-in', async () => {
    expect(await location('/admin')).toBe('/prijava?redirectTo=%2Fadmin')
  })
})

describe('signed-in customer', () => {
  beforeEach(() => signIn({ id: 'u1' }))

  it('sees the form inside the customer portal', async () => {
    const page: any = await InquiryLayout({ children: 'form' })
    expect(page.type).toBe(NarocnikLayout)
    expect(page.props.children).toBe('form')
  })

  it.each(['redirect', 'redirectTo'])('goes from sign-in to the page in ?%s=', async (name) => {
    expect(await location(`/prijava?${name}=/novo-povprasevanje`)).toBe('/novo-povprasevanje')
  })

  it.each(['redirect', 'redirectTo'])('stays on this site whatever ?%s= says', async (name) => {
    for (const target of ['https://example.com', '//example.com', '/\\example.com', '/\t/example.com', '/prijava', '/auth/callback?next=/x']) {
      expect(await location(`/prijava?${name}=${encodeURIComponent(target)}`)).toBe('/dashboard')
    }
  })

  it('goes to the dashboard when no page was asked for', async () => {
    expect(await location('/prijava')).toBe('/dashboard')
  })
})

describe('page to open after sign-in', () => {
  it('keeps pages of this site', () => {
    expect(getSafeNextPath('/novo-povprasevanje?kategorija=elektrika')).toBe('/novo-povprasevanje?kategorija=elektrika')
    expect(buildOAuthCallbackUrl({ next: '/novo-povprasevanje' })).toContain('next=%2Fnovo-povprasevanje')
  })

  it.each([null, '', 'novo-povprasevanje', 'https://example.com', '//example.com', '/\\example.com', '/prijava', '/prijava?x=1'])(
    'ignores %p',
    (value) => expect(getSafeNextPath(value)).toBeNull()
  )

  it.each(['app/(auth)/prijava/page.tsx', 'app/(auth)/registracija/registracija-form.tsx'])('%s uses only the checked page', (file) => {
    const source = readFileSync(join(process.cwd(), file), 'utf8')
    expect(source.match(/get\('redirect(To)?'\)/g)!.length).toBe(file.includes('prijava/') ? 2 : 1)
    expect(source).toMatch(/const redirectTarget = getSafeNextPath\(/)
  })
})
