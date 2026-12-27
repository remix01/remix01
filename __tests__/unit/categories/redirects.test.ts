/** @jest-environment node */
/** Pages of retired categories lead to the category that replaced them, by the rules in next.config.ts. */
import 'next/dist/server/node-environment-baseline' // the server sets this up first; the imports below need it
// The public entry, next/experimental/testing/server, also loads build tools that jest cannot parse.
import { unstable_getResponseFromNextConfig } from 'next/dist/experimental/testing/server/config-testing-utils'
import nextConfig from '@/next.config'
import { RETIRED_CATEGORIES } from '@/lib/categories/retired'

const pairs = Object.entries(RETIRED_CATEGORIES)

beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {})) // Next warns about the custom headers on every call
afterEach(() => jest.restoreAllMocks())

describe('redirects', () => {
  const visit = async (path: string) => {
    const res = await unstable_getResponseFromNextConfig({ url: `https://liftgo.net${path}`, nextConfig: nextConfig as any })
    return { status: res.status, to: res.headers.get('location')?.replace('https://liftgo.net', '') }
  }

  it.each(pairs)('/%s goes to /%s with 301, with and without a city', async (from, to) => {
    expect(await visit(`/${from}`)).toEqual({ status: 301, to: `/${to}` })
    expect(await visit(`/${from}/ljubljana`)).toEqual({ status: 301, to: `/${to}/ljubljana` })
  })

  it('the inquiry address from craftsman emails leads to the partner portal', async () => {
    expect(await visit('/obrtnik/povprasevanja/pov-1')).toEqual({ status: 307, to: '/partner-dashboard/povprasevanja/pov-1' })
    expect((await visit('/obrtnik/povprasevanja')).status).toBe(200)
  })

  it.each([...new Set(Object.values(RETIRED_CATEGORIES))])('/%s is not redirected again', async (kept) => {
    expect((await visit(`/${kept}`)).status).toBe(200)
    expect((await visit(`/${kept}/ljubljana`)).status).toBe(200)
  })
})
