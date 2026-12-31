import type { SupabaseClient } from '@supabase/supabase-js'
import { ALL_USERS_LIMITS_USD, budgetMode, SYSTEM_LIMITS_USD } from '@/lib/ai/budget'
import { GUEST_DAILY_BUDGET_USD, GUEST_MONTHLY_BUDGET_USD } from '@/lib/rate-limit/limiters'
import { alerting } from '@/lib/monitoring/alerting'
import { supabaseAdmin } from '@/lib/supabase-admin'

// The budget tables exist only after migrations_after_release, so the generated types do not know them
const db = supabaseAdmin as unknown as SupabaseClient

const THRESHOLDS = [100, 90, 50]
const NAMES: Record<string, string> = { users: 'prijavljeni uporabniki', system: 'admin in samodejna opravila', guests: 'gosti' }

type Row = { scope: string; period: 'day' | 'month'; startsOn: string; usd: number; limit: number }

/**
 * Tells the owner when a shared budget reaches 50, 90 or 100 %, once per threshold and period.
 * Open reservations count, because they count for the limit. Runs every hour (cron metrics-push).
 */
export async function alertOnBudgets(now = new Date()): Promise<number> {
  if (budgetMode() === 'off') return 0

  let sent = 0
  for (const row of await usage(now)) {
    const percent = (row.usd / row.limit) * 100
    const threshold = THRESHOLDS.find((t) => percent >= t)
    if (!threshold) continue

    const budget = `${row.scope}/${row.period}/${row.startsOn}`
    const { data, error } = await db
      .from('alert_log')
      .select('id')
      .eq('alert_type', 'ai_budget')
      .eq('metadata->>budget', budget)
      .gte('metadata->threshold', threshold)
      .limit(1)
    if (error) throw new Error(`alert_log: ${error.message}`)
    if (data.length) continue

    await alerting.send({
      type: 'ai_budget',
      // An e-mail is sent only for 'critical'
      severity: threshold >= 90 ? 'critical' : 'warn',
      message: `AI proračun (${NAMES[row.scope]}, ${row.period === 'day' ? 'dan' : 'mesec'}): ${Math.floor(percent)} % od ${row.limit} USD`,
      metadata: { budget, threshold, usd: row.usd, limit: row.limit },
    })
    sent++
  }
  return sent
}

async function usage(now: Date): Promise<Row[]> {
  const day = now.toISOString().slice(0, 10)
  const month = `${day.slice(0, 7)}-01`
  const [periods, guests] = await Promise.all([
    db.from('ai_budget_periods').select('scope, period, starts_on, cost_usd, reserved_usd').in('scope', ['users', 'system']).in('starts_on', [day, month]),
    db.from('ai_guest_budget').select('day, cost_usd, reserved_usd').gte('day', month).lte('day', day),
  ])
  const failed = periods.error ?? guests.error
  if (failed) throw new Error(`AI budgets: ${failed.message}`)

  const limits: Record<string, { day?: number; month?: number }> = { users: ALL_USERS_LIMITS_USD, system: SYSTEM_LIMITS_USD }
  const spent = (r: { cost_usd: number | null; reserved_usd: number | null }) => Number(r.cost_usd) + Number(r.reserved_usd)
  const guestDays = guests.data ?? []
  return [
    ...(periods.data ?? [])
      // On the first of a month both periods start on the same date
      .filter((r) => r.starts_on === (r.period === 'day' ? day : month))
      .map((r) => {
        const period = r.period as Row['period']
        return { scope: r.scope, period, startsOn: r.starts_on, usd: spent(r), limit: limits[r.scope][period]! }
      }),
    { scope: 'guests', period: 'day', startsOn: day, usd: guestDays.filter((r) => r.day === day).reduce((sum, r) => sum + spent(r), 0), limit: GUEST_DAILY_BUDGET_USD },
    { scope: 'guests', period: 'month', startsOn: month, usd: guestDays.reduce((sum, r) => sum + spent(r), 0), limit: GUEST_MONTHLY_BUDGET_USD },
  ]
}
