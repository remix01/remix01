/**
 * Proves the AI cost limits (lib/ai/budget.ts) against a real, local database, from several processes.
 *
 *   NODE_OPTIONS=--conditions=react-server NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
 *   NEXT_PUBLIC_SUPABASE_ANON_KEY=… SUPABASE_SERVICE_ROLE_KEY=… npx tsx scripts/verify-ai-budget.ts
 *
 * Refuses to run against anything but localhost: it empties the budget tables. No AI call is made.
 */
import { createClient } from '@supabase/supabase-js'
import { fork } from 'child_process'
import { randomUUID } from 'crypto'
import { ALL_USERS_LIMITS_USD, reserveBudget, SYSTEM_LIMITS_USD, type Payer } from '../lib/ai/budget'
import { AIQuotaExhaustedError, AIQuotaUnavailableError } from '../lib/rate-limit/ai-quota'
import { supabaseAdmin } from '../lib/supabase-admin'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.error('Only a local Supabase is allowed.')
  process.exit(2)
}
const PROCESSES = 5
const db = supabaseAdmin as any

type Job = { payers: Payer[]; cost: number; times: number; settle?: number }
type Result = 'ok' | 'day' | 'month' | 'unavailable'
async function attempt(payer: Payer, cost: number, settle?: number): Promise<Result> {
  try {
    const reserved = await reserveBudget(payer, { model: 'verify', maxCostUsd: cost })
    if (settle !== undefined) await Promise.all([reserved.settle(settle), reserved.settle(settle)])
    return 'ok'
  } catch (error) {
    if (error instanceof AIQuotaExhaustedError) return error.period
    if (error instanceof AIQuotaUnavailableError) return 'unavailable'
    throw error
  }
}
const run = ({ payers, cost, times, settle }: Job) =>
  Promise.all(Array.from({ length: times }, (_, i) => attempt(payers[i % payers.length], cost, settle)))

if (process.send) {
  process.on('message', async (job: Job) => process.send!(await run(job)))
} else {
  void main().catch((error) => { console.error(error); process.exit(1) })
}

async function main() {
  const workers = Array.from({ length: PROCESSES }, () => fork(process.argv[1], [], { execArgv: process.execArgv }))
  /** 100 reservations at once from five processes */
  const everywhere = async (job: Omit<Job, 'times'>) => {
    const all = (await Promise.all(workers.map((worker) => new Promise<Result[]>((resolve) => {
      worker.once('message', resolve)
      worker.send({ ...job, times: 100 / PROCESSES })
    })))).flat()
    return all.reduce<Partial<Record<Result, number>>>((count, r) => ({ ...count, [r]: (count[r] ?? 0) + 1 }), {})
  }
  let failed = 0
  const check = (name: string, pass: boolean, seen: unknown) => {
    if (!pass) failed++
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(seen)}`)
  }
  const must = async (query: any) => { const { data, error } = await query; if (error) throw new Error(error.message); return data }
  const empty = async () => {
    await must(db.from('ai_budget_calls').delete().neq('model', ''))
    await must(db.from('ai_budget_periods').delete().neq('scope', ''))
  }
  const row = async (scope: string, period = 'day') =>
    (await must(db.from('ai_budget_periods').select('*').eq('scope', scope).eq('period', period)))[0]
  const total = (r: any) => Number(r.cost_usd) + Number(r.reserved_usd)

  const users: string[] = (await must(db.from('profiles').select('id').limit(8))).map((p: any) => p.id)
  const [ana, bor] = users
  await must(db.from('profiles').update({ subscription_tier: 'start' }).in('id', users))
  await must(db.from('profiles').update({ subscription_tier: 'pro' }).eq('id', bor))

  process.env.AI_BUDGET_MODE = 'enforce'
  const setMode = (mode: string) => { // the workers read their own environment
    process.env.AI_BUDGET_MODE = mode
    workers.forEach((w) => w.kill())
    workers.splice(0, PROCESSES, ...Array.from({ length: PROCESSES }, () => fork(process.argv[1], [], { execArgv: process.execArgv })))
  }
  setMode('enforce')

  await empty()
  let seen: any = await everywhere({ payers: [{ userId: ana }], cost: 0.3 })
  check('START, 0.50 a day, 100 calls of 0.30: exactly one', seen.ok === 1 && seen.day === 99, seen)
  seen = await everywhere({ payers: [{ userId: bor }], cost: 0.3 })
  check('PRO, 2.50 a day, 100 calls of 0.30: exactly eight', seen.ok === 8 && seen.day === 92, seen)

  await empty()
  await attempt({ userId: ana }, 0)
  await must(db.from('ai_budget_periods').update({ cost_usd: ALL_USERS_LIMITS_USD.day! - 0.25 }).eq('scope', 'users').eq('period', 'day'))
  seen = await everywhere({ payers: users.map((userId) => ({ userId })), cost: 0.1 })
  check('all users together: room for exactly two of 100, from eight users', seen.ok === 2 && total(await row('users')) <= ALL_USERS_LIMITS_USD.day!, seen)

  await empty()
  seen = await everywhere({ payers: [{ job: 'seo-pages', adminId: 'a' }, { job: 'lead-evaluation' }, { job: 'admin-briefing', adminId: 'b' }], cost: 0.15 })
  check('system, 2.00 a day, 100 calls of 0.15: exactly 13', seen.ok === 13 && total(await row('system')) <= SYSTEM_LIMITS_USD.day!, seen)

  await empty()
  seen = await everywhere({ payers: [{ job: 'test-anthropic', adminId: 'a' }], cost: 0.0001 })
  check('10 calls a day per admin', seen.ok === 10 && (await attempt({ job: 'test-anthropic', adminId: 'b' }, 0.0001)) === 'ok', seen)
  seen = await attempt({ job: 'queued-agent' }, 0)
  check('a job without approval is refused', seen === 'day', seen)

  await empty()
  await attempt({ job: 'seo-pages', adminId: 'a' }, 0)
  await must(db.from('ai_budget_periods').update({ cost_usd: SYSTEM_LIMITS_USD.month! - 0.1 }).eq('scope', 'system').eq('period', 'month'))
  seen = await everywhere({ payers: [{ job: 'seo-pages', adminId: 'a' }], cost: 0.06 })
  check('system, 20 a month: one more call, then "month"', seen.ok === 1 && seen.month === 99, seen)

  await empty()
  seen = await everywhere({ payers: users.map((userId) => ({ userId })), cost: 0.01, settle: 0.001 })
  const [settled, open] = [await row('users'), await must(db.from('ai_budget_calls').select('request_id').is('cost_usd', null))]
  check('reserving and settling twice at once: no deadlock, every cost counted once',
    seen.ok === 100 && Number(settled.cost_usd) === 0.1 && Number(settled.reserved_usd) === 0 && open.length === 0, { seen, cost: settled.cost_usd, reserved: settled.reserved_usd })

  await empty()
  const args = { p_request_id: randomUUID(), p_max_cost: 0.1, p_limits: [{ scope: 'system', day: 2 }], p_enforce: true, p_model: 'verify' }
  const repeated = await Promise.all(Array.from({ length: 20 }, () => db.rpc('reserve_ai_budget', args)))
  seen = { accepted: repeated.filter((r) => !r.error).length, calls: (await row('system')).calls, reserved: (await row('system')).reserved_usd }
  check('one request id reserves once', seen.accepted === 1 && seen.calls === 1 && Number(seen.reserved) === 0.1, seen)

  await empty()
  const held = await reserveBudget({ userId: ana }, { model: 'verify', maxCostUsd: 0.4 })
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  await must(db.from('ai_budget_periods').update({ starts_on: yesterday }).eq('period', 'day'))
  await must(db.from('ai_budget_calls').update({ day: yesterday }).neq('model', ''))
  const nextDay = await attempt({ userId: ana }, 0.4)
  await held.settle(0.01)
  const days = await must(db.from('ai_budget_periods').select('starts_on, cost_usd, reserved_usd').eq('scope', 'users').eq('period', 'day').order('starts_on'))
  check('a new day starts empty; a late cost belongs to its own day', nextDay === 'ok' && Number(days[0].cost_usd) === 0.01 && Number(days[1].reserved_usd) === 0.4, days)

  setMode('measure')
  await empty()
  seen = await everywhere({ payers: [{ userId: ana }], cost: 0.3, settle: 0.1 })
  const measured = await row(`user:${ana}`)
  check('measuring refuses nobody and records what it would refuse',
    seen.ok === 100 && measured.calls === 100 && measured.over_limit > 0 && Math.abs(Number(measured.cost_usd) - 10) < 1e-6, { seen, over: measured.over_limit, cost: measured.cost_usd })

  const visitor = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
  const denied = await Promise.all([
    visitor.from('ai_budget_periods').select('scope'), visitor.from('ai_budget_calls').select('model'),
    visitor.rpc('reserve_ai_budget', args), visitor.rpc('settle_ai_budget', { p_request_id: args.p_request_id, p_actual_cost: 0 }),
  ])
  check('a visitor can neither read nor call anything', denied.every((r) => r.error?.code === '42501'), denied.map((r) => r.error?.code))

  await empty()
  workers.forEach((w) => w.kill())
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  process.exit(failed ? 1 : 0)
}
