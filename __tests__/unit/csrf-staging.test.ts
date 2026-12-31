import { NextRequest } from 'next/server'

const STAGING = 'https://staging.example.test'
const original = process.env

function allows(origin: string, env: Record<string, string>) {
  process.env = { ...original, APP_ENV: '', NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: `${STAGING}/`, ...env }
  let allowed = false
  jest.isolateModules(() => {
     
    const { validateCsrfOrigin } = require('@/lib/csrf')
    allowed = validateCsrfOrigin(new NextRequest('https://x.test/api/x', { method: 'POST', headers: { origin } }))
  })
  return allowed
}

describe('CSRF origins of staging', () => {
  afterAll(() => { process.env = original })

  it('allows its own address on staging only', () => {
    expect(allows(STAGING, { APP_ENV: 'staging' })).toBe(true)
    expect(allows(STAGING, {})).toBe(false)
  })

  it('keeps the rest as it was', () => {
    expect(allows('https://liftgo.net', {})).toBe(true)
    expect(allows('https://evil.example', { APP_ENV: 'staging' })).toBe(false)
  })
})
