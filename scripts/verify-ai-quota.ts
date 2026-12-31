/**
 * Proves the AI quotas against a real Redis and a real database, both separate and local.
 *
 *   NODE_OPTIONS=--conditions=react-server KV_REST_API_URL=http://127.0.0.1:8079 KV_REST_API_TOKEN=… \
 *   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=… npx tsx scripts/verify-ai-quota.ts
 *
 * Refuses to run against anything but localhost: it adds keys and guest budget rows.
 * A separate, empty Upstash database is allowed when AI_QUOTA_VERIFY_REDIS_HOST repeats its host name.
 * The production database is never empty, so it is refused. Supabase stays local.
 */
import { fork } from 'child_process'
import { randomUUID } from 'crypto'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { NextRequest } from 'next/server'
import { getRedis, resetRedis } from '../lib/cache/redis-client'
import { AIQuotaUnavailableError, claimFixedWindow, claimSlidingWindow } from '../lib/rate-limit/ai-quota'
import { reserveGuestBudget, settleGuestBudget, withinDailyAILimit, withinGuestDailyLimit } from '../lib/rate-limit/limiters'
import { supabaseAdmin } from '../lib/supabase-admin'

process.env.AI_QUOTA_GUARD_ENABLED = 'true'
const PROCESSES = 5
const PER_PROCESS = 20
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/
const redisUrl = process.env.KV_REST_API_URL ?? ''
const NAMED_HOST = process.env.AI_QUOTA_VERIFY_REDIS_HOST
const remote = Boolean(NAMED_HOST) && redisUrl.replace(/\/$/, '') === `https://${NAMED_HOST}`
if (!(LOCAL.test(redisUrl) || remote) || !LOCAL.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')) {
  console.error('Only a local Redis and a local Supabase are allowed.')
  process.exit(2)
}

type Job = { kind: 'fixed' | 'sliding' | 'budget' | 'guest' | 'endpoint'; key: string; limit: number; requestId?: string; cost?: number }

async function attempt({ kind, key, limit, requestId, cost = 0 }: Job): Promise<boolean> {
  if (kind === 'fixed') return (await claimFixedWindow(key, { limit, endsAt: Date.now() + 60_000, requestId })).allowed
  if (kind === 'sliding') return (await claimSlidingWindow(key, { limit, windowMs: 60_000, requestId })).allowed
  if (kind === 'endpoint') return withinDailyAILimit(key, 'verify')
  if (kind === 'guest') return withinGuestDailyLimit(new NextRequest('http://localhost/', { headers: { 'x-forwarded-for': key } }))
  return (await reserveGuestBudget({ requestId: requestId ?? randomUUID(), maxCostUsd: cost, model: 'verify', intent: 'verify' })) === 'reserved'
}

if (process.send) {
  // Worker: loads everything, waits for the common start, then fires all its requests at once.
  process.on('message', async (job: Job) => {
    const answers = await Promise.all(Array.from({ length: PER_PROCESS }, () => attempt(job)))
    process.send!(answers.filter(Boolean).length)
  })
  process.send('ready')
} else {
  void main()
}

let failed = 0
const check = (name: string, passed: boolean, detail: unknown) => {
  if (!passed) failed++
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}  (${JSON.stringify(detail)})`)
}

async function main() {
  const redis = getRedis()!
  if (remote && (await redis.dbsize()) > 0) {
    console.error('The remote Redis is not empty. Use a separate, empty database.')
    process.exit(2)
  }
  const run = randomUUID()
  const key = (name: string) => `aiq:verify:${run}:${name}`

  const workers = await Promise.all(
    Array.from({ length: PROCESSES }, async () => {
      const worker = fork(process.argv[1], [], { execArgv: process.execArgv, silent: false })
      await new Promise((resolve) => worker.once('message', resolve))
      return worker
    })
  )
  const together = async (job: Job) => {
    const counts = await Promise.all(
      workers.map((worker) => new Promise<number>((resolve) => { worker.once('message', (n) => resolve(n as number)); worker.send(job) }))
    )
    return counts.reduce((a, b) => a + b, 0)
  }
  const requests = `${PROCESSES * PER_PROCESS} requests from ${PROCESSES} processes`

  for (const kind of ['fixed', 'sliding'] as const) {
    const rounds: number[] = []
    for (let i = 0; i < 10; i++) rounds.push(await together({ kind, key: key(`${kind}-${i}`), limit: 1 }))
    check(`${kind}: ${requests}, limit 1, allowed in 10 rounds`, rounds.every((n) => n === 1), rounds)
  }
  const userId = randomUUID()
  const endpoint = await together({ kind: 'endpoint', key: userId, limit: 0 })
  check(`daily endpoint limit: ${requests}, limit 50`, endpoint === 50, endpoint)
  const address = `198.51.100.${Math.floor(Math.random() * 250)}`
  const guest = await together({ kind: 'guest', key: address, limit: 0 })
  check(`guest daily limit: ${requests}, limit 20`, guest === 20, guest)
  // Every key of this run that names the visitor or the time window
  const keys = [...(await redis.keys('aiq:*')), ...(await redis.keys('rl:*'))]
  check('no key holds an IP address or an e-mail', !keys.some((k) => /\d+\.\d+\.\d+\.\d+|@/.test(k)), { keys: keys.length })

  // One request id is one place, however often the command arrives
  const same = await together({ kind: 'fixed', key: key('same'), limit: 5, requestId: 'one' })
  const sameSliding = await together({ kind: 'sliding', key: key('same-sliding'), limit: 5, requestId: 'one' })
  const places = [Number(await redis.hget(key('same'), 'n')), await redis.zcard(key('same-sliding'))]
  check(`the same request id ${PROCESSES * PER_PROCESS} times takes one place`, same === 100 && sameSliding === 100 && places.join() === '1,1', places)

  // Reset, and an expiry that calls do not move
  const short = key('reset')
  const claim = () => claimFixedWindow(short, { limit: 1, endsAt: Date.now() + 1_500 })
  const first = await claim()
  await new Promise((resolve) => setTimeout(resolve, 700))
  const second = await claim()
  const ttl = await redis.pttl(short)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  const third = await claim()
  check('fixed: refused in the window, expiry not extended, allowed after it', first.allowed && !second.allowed && ttl < 900 && third.allowed, { ttl })
  const slide = () => claimSlidingWindow(key('slide'), { limit: 1, windowMs: 1_000 })
  const slides = [(await slide()).allowed, (await slide()).allowed]
  await new Promise((resolve) => setTimeout(resolve, 1_100))
  slides.push((await slide()).allowed)
  check('sliding: refused in the window, allowed after it', slides.join() === 'true,false,true', slides)

  const released = await claimFixedWindow(key('release'), { limit: 1, endsAt: Date.now() + 60_000 })
  await released.release()
  await released.release()
  const again = [await claimFixedWindow(key('release'), { limit: 1, endsAt: Date.now() + 60_000 }), await claimFixedWindow(key('release'), { limit: 1, endsAt: Date.now() + 60_000 })]
  check('a place given back twice is free once', again[0].allowed && !again[1].allowed, again.map((c) => c.allowed))

  // Redis lost its data: the database count stops the user
  const lost = key('lost')
  await claimFixedWindow(lost, { limit: 3, endsAt: Date.now() + 60_000 })
  await redis.del(lost)
  const recovered = [
    (await claimFixedWindow(lost, { limit: 3, known: 2, endsAt: Date.now() + 60_000 })).allowed,
    (await claimFixedWindow(lost, { limit: 3, known: 2, endsAt: Date.now() + 60_000 })).allowed,
  ]
  check('after lost Redis data the database count still applies', recovered.join() === 'true,false', recovered)

  // A guest has no count in the database: this is what a loss of the Redis data costs
  const visitor = `198.51.100.${250 + Math.floor(Math.random() * 5)}`
  const beforeLoss = await together({ kind: 'guest', key: visitor, limit: 0 })
  const guestKeys = await redis.keys('aiq:guest:*')
  if (guestKeys.length) await redis.del(...guestKeys)
  const afterLoss = await together({ kind: 'guest', key: visitor, limit: 0 })
  check('KNOWN LIMIT: lost Redis data gives a guest 20 new messages, no more', beforeLoss === 20 && afterLoss === 20, { beforeLoss, afterLoss })

  // Faults between the server and Redis
  let fault: 'none' | 'lose-answer' | 'hang' = 'none'
  let faults = 0
  const proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const mode = fault
    if (mode === 'hang') return void setTimeout(() => res.destroy(), 4_000)
    const answer = await fetch(redisUrl + req.url, { method: 'POST', headers: { authorization: req.headers.authorization!, 'content-type': 'application/json' }, body: Buffer.concat(chunks) })
    const text = await answer.text()
    if (mode === 'lose-answer') { fault = 'none'; faults++; return void res.destroy() }
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(text)
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => proxy.once('listening', resolve))
  const pointAt = (url: string) => { process.env.KV_REST_API_URL = url; resetRedis() }
  pointAt(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`)

  fault = 'lose-answer'
  const repeated = await claimFixedWindow(key('repeat'), { limit: 1, endsAt: Date.now() + 60_000 })
  check('Redis ran the command, the answer was lost, the client repeated it: one place', repeated.allowed && repeated.used === 1 && faults === 1, { used: repeated.used, faults })

  const refusedBy = async (call: () => Promise<unknown>) => {
    const startedAt = Date.now()
    const error = await call().then(() => null, (e) => e)
    return { refused: error instanceof AIQuotaUnavailableError, ms: Date.now() - startedAt }
  }
  fault = 'hang'
  const hung = await refusedBy(() => claimFixedWindow(key('hang'), { limit: 1, endsAt: Date.now() + 60_000 }))
  check('Redis hangs: refused within 2.5 s', hung.refused && hung.ms < 2_500, hung)
  proxy.closeAllConnections()
  await new Promise((resolve) => proxy.close(resolve))
  const down = await refusedBy(() => withinDailyAILimit(randomUUID(), 'verify'))
  const downGuest = await refusedBy(() => withinGuestDailyLimit(new NextRequest('http://localhost/', { headers: { 'x-forwarded-for': address } })))
  check('Redis is down: user and guest refused', down.refused && downGuest.refused, { down, downGuest })
  pointAt(redisUrl)
  check('Redis is back: allowed again', await withinDailyAILimit(randomUUID(), 'verify'), true)
  check('… and the used-up guest limit still applies', !(await attempt({ kind: 'guest', key: visitor, limit: 0 })), visitor.replace(/\d+$/, 'x'))

  // The shared guest budget, in the database
  const today = new Date().toISOString().slice(0, 10)
  const budget = async () => {
    const { data } = await supabaseAdmin.from('ai_guest_budget' as never).select('reserved_usd, cost_usd').eq('day', today).maybeSingle() as { data: { reserved_usd: number; cost_usd: number } | null }
    return { reserved: Number(data?.reserved_usd ?? 0), cost: Number(data?.cost_usd ?? 0) }
  }
  const before = await budget()
  const left = 5 - before.reserved - before.cost
  // Seven calls fit, the eighth does not
  const cost = Math.floor((left / 7.5) * 1e6) / 1e6
  const reserved = await together({ kind: 'budget', key: '', limit: 0, cost })
  const after = await budget()
  check(`guest budget: ${requests}, room for 7`, left > 0.01 && reserved === 7 && after.reserved + after.cost <= 5, { reserved, total: after.reserved + after.cost })

  const small = Math.floor(((5 - after.reserved - after.cost) / 3) * 1e6) / 1e6
  const requestId = randomUUID()
  const twice = await Promise.all([1, 2].map(() => reserveGuestBudget({ requestId, maxCostUsd: small, model: 'verify', intent: 'verify' })))
  const once = await budget()
  check('budget: the same request reserves once', twice.sort().join() === 'reserved,unavailable' && Math.abs(once.reserved - after.reserved - small) < 1e-6, twice)
  await Promise.all([settleGuestBudget(requestId, small / 2), settleGuestBudget(requestId, small / 2)])
  const settled = await budget()
  check('budget: settled twice, counted once', Math.abs(settled.cost - after.cost - small / 2) < 1e-6 && Math.abs(settled.reserved - after.reserved) < 1e-6, settled)

  // Lost Redis data does not touch the shared budget
  const rest = await budget()
  const left2 = 5 - rest.reserved - rest.cost
  const lostKeys = await redis.keys('aiq:guest:*')
  if (lostKeys.length) await redis.del(...lostKeys)
  const over = await together({ kind: 'budget', key: '', limit: 0, cost: left2 + 0.000001 })
  check(`after lost Redis data the used-up guest budget still refuses ${PROCESSES * PER_PROCESS} requests`, over === 0, { over })

  const mine = await redis.keys(`aiq:verify:${run}:*`)
  if (mine.length) await redis.del(...mine)
  if (remote) await redis.flushdb() // it was empty before
  workers.forEach((worker) => worker.disconnect())
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED')
  process.exit(failed ? 1 : 0)
}
