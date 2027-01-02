/** The guards must hold inside Jest, also when a proxy on this machine would add real credentials. */
import net from 'node:net'
import http from 'node:http'

const { probe, names } = require('../safety/probe.cjs')
const { closeProxies, proxyPort } = require('../safety/network-guard.cjs')
const { isLocalCommand } = require('../safety/programs.cjs')
const { productionVariables, assertSafe, removeKeys } = require('../safety/environment-guard.cjs')

const connections: string[] = []
let proxy: http.Server
let address: string

beforeAll(async () => {
  proxy = http.createServer((_request, response) => response.end('ok'))
  proxy.on('connection', () => connections.push('reached'))
  await new Promise<void>((done) => { proxy.listen(0, '127.0.0.1', done) })
  address = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`
})
afterAll(() => new Promise((done) => { proxy.close(done) }))
afterEach(() => { delete process.env.TEST_ALLOW_LOCAL_PORTS })

it('lets nothing out, not even to the proxy on this machine', async () => {
  process.env.PROBE_PROXY = address
  const results = await probe(address)
  expect(Object.keys(results)).toEqual(names)
  for (const name of names) {
    expect(`${name}: ${results[name]}`).toMatch(name === 'resend' ? /Unable to fetch data/ : /Test network is closed/)
  }
  expect(connections).toEqual([])
})

it('opens one local port on request, but never the port of a proxy', async () => {
  const port = new URL(address).port
  process.env.TEST_ALLOW_LOCAL_PORTS = port
  expect((await fetch(address)).status).toBe(200)
  expect(connections).toHaveLength(1)

  process.env.HTTPS_PROXY = address
  closeProxies()
  expect(process.env.HTTPS_PROXY).toBeUndefined()
  await expect(fetch(address, { headers: { connection: 'close' }, method: 'POST' })).rejects.toThrow()
})

it.each([
  ['http://127.0.0.1:8080', '8080'], ['http://user:x@127.0.0.1:8080/', '8080'], ['127.0.0.1:8080', '8080'],
  ['http://127.0.0.1', '80'], ['http://127.0.0.1:80', '80'], ['https://localhost', '443'], ['localhost', '80'],
  ['socks5://127.0.0.1', '1080'], ['', undefined],
])('knows the port of the proxy %s', (value, port) => {
  expect(proxyPort(value)).toBe(port)
})

it('opens no other host, whatever the setting says', async () => {
  process.env.TEST_ALLOW_LOCAL_PORTS = '443,80'
  for (const url of ['https://whabaeatixtymbccwigu.supabase.co', 'https://api.stripe.com', 'https://api.resend.com']) {
    await expect(fetch(url)).rejects.toMatchObject({ cause: { code: 'ERR_TEST_NETWORK_CLOSED' } })
  }
})

it.each(['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'])('starts no other program through %s', (name) => {
  for (const source of ['child_process', 'node:child_process']) expect(() => require(source)[name]('curl')).toThrow('Test network is closed')
})

it.each([
  ['git ls-files app', true], ['find app -name route.ts | sort', true], ['grep -rlE "a|curl" app || true', true],
  ['getconf GNU_LIBC_VERSION 2>&1 || true; ldd --version 2>&1 || true', true],
  ['curl https://x', false], ['true; curl https://x', false], ['true && psql x', false], ['grep $(curl https://x) app', false],
  ['grep "`curl https://x`" app', false], ['find . -exec curl https://x +', false], ['git push', false], ['git fetch; git grep x', false],
  ['FOO=1 curl https://x', false], ['true | node -e x', false], ['', false],
])('reads the repository, but runs nothing else: %s', (command, allowed) => {
  expect(isLocalCommand(command)).toBe(allowed)
})

it('still runs the local programs the tests use', () => {
  expect(require('child_process').execFileSync('git', ['grep', '-l', 'network-guard'], { encoding: 'utf8' })).toContain('__tests__')
  expect(() => require('child_process').execFileSync('git', ['fetch'])).toThrow('Test network is closed')
})

it('starts no worker thread, which would have its own network', () => {
  const { Worker } = require('node:worker_threads')
  expect(() => new Worker('', { eval: true })).toThrow('Test network is closed')
})

describe('environment', () => {
  const jwt = (payload: object) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.x`

  it.each([
    ['STRIPE_SECRET_KEY', 'sk_live_x'], ['OTHER', 'rk_live_x'], ['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_live_x'],
    ['NEXT_PUBLIC_SUPABASE_URL', 'https://whabaeatixtymbccwigu.supabase.co'],
    ['DATABASE_URL', 'postgres://postgres.whabaeatixtymbccwigu:x@pooler.example.com:6543/postgres'],
    ['SUPABASE_SERVICE_ROLE_KEY', jwt({ ref: 'whabaeatixtymbccwigu', role: 'service_role' })],
  ])('stops for production in %s and does not print the value', (name, value) => {
    expect(productionVariables({ [name]: value })).toHaveLength(1)
    expect(() => assertSafe({ [name]: value })).toThrow(name)
    try { assertSafe({ [name]: value }) } catch (error) { expect(String(error)).not.toContain(value) }
  })

  it('accepts test values', () => {
    expect(() => assertSafe({ STRIPE_SECRET_KEY: 'sk_test_x', SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: 'staging' }) })).not.toThrow()
  })

  it('takes away keys that send or spend', () => {
    const env: Record<string, string> = { RESEND_API_KEY: 'x', QSTASH_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', SMTP_PASSWORD: 'x', NODE_ENV: 'test' }
    removeKeys(env)
    expect(env).toEqual({ NODE_ENV: 'test' })
  })
})
