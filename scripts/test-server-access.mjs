/**
 * The real Next.js server, without any network, asked like a stranger would: no session, no signature.
 *   pnpm test:server
 */
import { spawn } from 'node:child_process'
if (process.env.LIFTGO_ISOLATED !== '1') throw new Error('Run it with scripts/isolated.sh')

const PORT = 3999
const id = '11111111-1111-4111-8111-111111111111'
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', String(PORT), '-H', '127.0.0.1'], {
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${PORT}`, NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'made-up',
    SUPABASE_SERVICE_ROLE_KEY: 'made-up', STRIPE_SECRET_KEY: 'sk_test_made_up', STRIPE_WEBHOOK_SECRET: 'whsec_made_up', CRON_SECRET: 'made-up-secret',
  },
})
let log = ''
for (const stream of [server.stdout, server.stderr]) stream.on('data', (data) => { log += data })

const ask = (method, path, body, headers = {}) => fetch(`http://127.0.0.1:${PORT}${path}`, {
  method, redirect: 'manual', signal: AbortSignal.timeout(60_000),
  headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${PORT}`, 'idempotency-key': '22222222-2222-4222-8222-222222222222', ...headers },
  body: body && JSON.stringify(body),
})
const cases = [
  ['POST', '/api/escrow/release', { escrowId: id }], ['POST', '/api/escrow/refund', { escrowId: id }], ['POST', '/api/escrow/create', { ponudbaId: id }],
  ['POST', '/api/escrow/dispute', { escrowId: id, reason: 'Delo ni dokončano' }], ['GET', `/api/escrow/audit/${id}`],
  ['POST', '/api/payments/create-intent', { ponudbaId: id }], ['POST', '/api/admin/escrow/resolve-dispute', { escrowId: id, resolution: 'full_refund' }],
  ['GET', '/api/admin/disputes'], ['GET', `/api/admin/disputes/${id}/details`], ['GET', `/api/admin/disputes/${id}/ai-analysis`],
  ['GET', '/api/offers'], ['POST', '/api/offers', { partner_id: id }], ['POST', '/api/ponudbe', { obrtnik_id: id }],
  ['GET', '/api/cron/escrow-auto-release'], ['GET', '/api/cron/escrow-auto-release', undefined, { authorization: 'Bearer wrong' }],
  ['POST', '/api/webhooks/stripe', { type: 'payment_intent.succeeded' }], ['POST', '/api/webhooks/stripe', { type: 'payment_intent.succeeded' }, { 'stripe-signature': 't=1,v1=00' }],
]
let failed = 0
try {
  for (let n = 0; ; n++) {
    if (await ask('GET', '/api/csrf-probe').then(() => true, () => false)) break
    if (n > 60) throw new Error('The server did not start')
    await new Promise((done) => setTimeout(done, 500))
  }
  for (const [method, path, body, headers] of cases) {
    const response = await ask(method, path, body, headers)
    const text = await response.text()
    const ok = [400, 401, 403].includes(response.status) && !/"(ok|success)":\s*true/.test(text)
    if (!ok) failed++
    console.log(ok ? 'ok' : 'NOT OK', response.status, method, path, headers ? Object.keys(headers)[0] : '', text.slice(0, 110).replaceAll('\n', ' '))
  }
} finally {
  process.kill(-server.pid, 'SIGKILL')
}
if (failed) { console.log(log.slice(-3000)); process.exit(1) }
