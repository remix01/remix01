/** @jest-environment node */
import { NextRequest } from 'next/server'

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: {} }))
jest.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}))

const STAGING = 'liftgo-env-staging.vercel.app'
const before = { ...process.env }
afterEach(() => { process.env = { ...before } })

async function location(host: string, env: Record<string, string>) {
  process.env = { ...before, ...env }
  let response!: Response
  await jest.isolateModulesAsync(async () => {
    const { proxy } = await import('@/proxy')
    response = await proxy(new NextRequest(`https://${host}/registracija`, { headers: { host } }))
  })
  return response.headers.get('location')
}

describe('canonical address', () => {
  const staging = { APP_ENV: 'staging', NEXT_PUBLIC_APP_URL: `https://${STAGING}` }

  it('staging stays on its own address', async () => {
    expect(await location(STAGING, staging)).toBeNull()
  })
  it('staging sends its other vercel.app addresses away', async () => {
    expect(await location('other.vercel.app', staging)).toBe('https://liftgo.net/registracija')
  })
  it('without APP_ENV=staging nothing changes', async () => {
    const env = { APP_ENV: '', NEXT_PUBLIC_APP_URL: `https://${STAGING}` }
    expect(await location(STAGING, env)).toBe('https://liftgo.net/registracija')
    expect(await location('www.liftgo.net', env)).toBe('https://liftgo.net/registracija')
    expect(await location('liftgo.net', env)).toBeNull()
  })
})
