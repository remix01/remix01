/**
 * The real Next.js server, without any network, asked like a stranger would: no session, no signature.
 *   pnpm test:server
 */
import { spawn } from 'node:child_process'
if (process.env.LIFTGO_ISOLATED !== '1') throw new Error('Run it with scripts/isolated.sh')

// An origin that the CSRF check allows, so that it is the sign-in that refuses; free, because the network is our own
const PORT = 3000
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
const FOREIGN = { origin: 'https://example.test' }
const event = { type: 'payment_intent.succeeded' }
/** Method, path, the exact status and a word of the answer that names the reason, body, headers */
const cases = [
  ['POST', '/api/escrow/release', 401, 'UNAUTHORIZED', { escrowId: id }],
  ['POST', '/api/escrow/refund', 403, 'Only admin', { escrowId: id }],
  ['POST', '/api/escrow/create', 401, 'UNAUTHORIZED', { ponudbaId: id }],
  ['POST', '/api/escrow/dispute', 401, 'UNAUTHORIZED', { escrowId: id, reason: 'Delo ni dokončano' }],
  ['GET', `/api/escrow/audit/${id}`, 401, 'false'],
  ['POST', '/api/payments/create-intent', 401, 'not logged in', { ponudbaId: id }],
  ['POST', '/api/admin/escrow/resolve-dispute', 403, 'Samo admin', { escrowId: id, resolution: 'full_refund' }],
  ['GET', '/api/admin/disputes', 401, 'UNAUTHORIZED'],
  ['GET', `/api/admin/disputes/${id}/details`, 401, 'Unauthorized'],
  ['GET', `/api/admin/disputes/${id}/ai-analysis`, 401, 'error'],
  ['GET', '/api/offers', 401, 'UNAUTHORIZED'],
  ['POST', '/api/offers', 401, 'UNAUTHORIZED', { partner_id: id }],
  ['POST', '/api/ponudbe', 401, 'UNAUTHORIZED', { obrtnik_id: id }],
  ['POST', '/api/ponudbe', 403, 'CSRF_INVALID', { obrtnik_id: id }, FOREIGN],
  ['GET', '/api/cron/escrow-auto-release', 401, 'Unauthorized'],
  ['GET', '/api/cron/escrow-auto-release', 401, 'Unauthorized', undefined, { authorization: 'Bearer wrong' }],
  ['POST', '/api/webhooks/stripe', 400, 'Manjka stripe-signature', event],
  ['POST', '/api/webhooks/stripe', 400, 'Neveljaven podpis', event, { 'stripe-signature': 't=1,v1=00' }],
]
let failed = 0
try {
  for (let n = 0; ; n++) {
    if (await ask('GET', '/api/csrf-probe').then(() => true, () => false)) break
    if (n > 60) throw new Error('The server did not start')
    await new Promise((done) => setTimeout(done, 500))
  }
  for (const [method, path, status, reason, body, headers] of cases) {
    const response = await ask(method, path, body, headers)
    const text = await response.text()
    const ok = response.status === status && text.includes(reason)
    if (!ok) failed++
    console.log(ok ? 'ok' : 'NOT OK', response.status, method, path, headers ? Object.keys(headers)[0] : '', text.slice(0, 110).replaceAll('\n', ' '))
  }
} finally {
  process.kill(-server.pid, 'SIGKILL')
}
if (failed) { console.log(log.slice(-3000)); process.exit(1) }
