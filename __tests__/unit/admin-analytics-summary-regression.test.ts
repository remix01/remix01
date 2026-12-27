import { NextRequest } from 'next/server'
import { GET } from '@/app/api/admin/analytics/summary/route'

type Row = Record<string, string | null>
const tables: Record<string, Row[]> = {}
let trendError = false
const queries: Array<{ table: string; columns: string; filters: Array<[string, string]> }> = []

jest.mock('@/lib/admin-auth', () => ({
  requireAdmin: jest.fn(async () => ({ userId: 'admin' })),
  toAdminAuthFailure: () => ({ code: 'INTERNAL_ERROR' }),
}))
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (table: string) => mockQuery(table) },
}))

type QueryResult = { data: Row[] | null; count: number; error: { message: string } | null }
class MockQuery implements PromiseLike<QueryResult> {
  private predicates: Array<(row: Row) => boolean> = []
  private head = false
  private invalidColumn = false
  private query: (typeof queries)[number]

  constructor(private table: string) {
    this.query = { table, columns: '', filters: [] }
    queries.push(this.query)
  }
  select(columns: string, options?: { head?: boolean }) {
    this.query.columns = columns
    this.head = !!options?.head
    return this
  }
  gte(column: string, value: string) {
    this.query.filters.push(['gte', column])
    if (this.table === 'povprasevanja' && column === 'paid_at') this.invalidColumn = true
    this.predicates.push(row => row[column] != null && row[column] >= value)
    return this
  }
  lt(column: string, value: string) {
    this.predicates.push(row => row[column] != null && row[column] < value)
    return this
  }
  eq(column: string, value: unknown) {
    this.predicates.push(row => row[column] === value)
    return this
  }
  in(column: string, values: unknown[]) {
    this.predicates.push(row => values.includes(row[column]))
    return this
  }
  not(column: string) {
    this.predicates.push(row => row[column] != null)
    return this
  }
  order() { return this }
  then<TResult1 = QueryResult, TResult2 = never>(
    resolve?: ((result: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    const rows = (tables[this.table] || []).filter(row => this.predicates.every(filter => filter(row)))
    const error = this.invalidColumn || (trendError && this.table === 'analytics_events' && this.query.columns === 'created_at, event')
      ? { message: 'Query failed' } : null
    const data = this.query.columns === 'created_at:paid_at'
      ? rows.map(row => ({ created_at: row.paid_at })) : rows
    return Promise.resolve({ data: error || this.head ? null : data, count: rows.length, error }).then(resolve, reject)
  }
}
function mockQuery(table: string) { return new MockQuery(table) }

type Summary = {
  ok: boolean
  today: { conversions: number }
  funnel: { paid: number }
  last7Days: Array<{ date: string; events: number; inquiries: number; conversions: number }>
  topCategories: Array<{ category: string; count: number }>
}

const today = new Date(2026, 11, 27).toISOString()
const todayKey = today.split('T')[0]
function payment(id: string, overrides: Row = {}): Row {
  return { id, paid_at: today, created_at: '2026-01-01T12:00:00.000Z', status: 'paid', stripe_charge_id: `ch_${id}`, stripe_payment_intent_id: `pi_${id}`, ...overrides }
}
function event(name = 'inquiry_submitted', category: string | null = 'plumbing'): Row {
  return { created_at: today, event: name, category_id: category, partner_id: 'partner' }
}
async function summary() {
  const response = await GET(new NextRequest('http://localhost/api/admin/analytics/summary'))
  expect(response.status).toBe(200)
  const body: Summary = await response.json()
  expect(body.ok).toBe(true)
  expect(Object.keys(body).sort()).toEqual(['ok', 'today', 'last7Days', 'topCategories', 'funnel', 'dataSources'].sort())
  expect(body.last7Days).toHaveLength(7)
  return body
}
function conversions(body: Summary) {
  return body.last7Days.reduce((sum: number, day: Summary['last7Days'][number]) => sum + day.conversions, 0)
}
beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date(today))
  Object.keys(tables).forEach(key => delete tables[key])
  queries.length = 0
  trendError = false
  tables.povprasevanja = [{ created_at: today, kategorija: 'plumbing' }]
})
afterEach(() => jest.useRealTimers())

it('returns a successful category fallback without analytics events', async () => {
  tables.escrow_transactions = [payment('one')]
  const body = await summary()
  expect(body.topCategories).toEqual([{ category: 'plumbing', count: 1 }])
  expect(conversions(body)).toBe(1)
  expect(queries.find(query => query.table === 'povprasevanja' && query.columns === 'kategorija')?.filters).toContainEqual(['gte', 'created_at'])
})
it('returns a successful category fallback when events have no category IDs', async () => {
  tables.analytics_events = [event('inquiry_submitted', null)]
  expect((await summary()).topCategories).toEqual([{ category: 'plumbing', count: 1 }])
})
it('includes confirmed payments in daily statistics with analytics events', async () => {
  tables.analytics_events = [event()]
  tables.escrow_transactions = [payment('one')]
  const body = await summary()
  expect(body.last7Days.find((day) => day.date === todayKey)?.conversions).toBe(1)
  expect(body.today.conversions).toBe(1)
  expect(body.funnel.paid).toBe(1)
})
it('reports zero conversions for analytics payment events without confirmed payments', async () => {
  tables.analytics_events = [event('payment_completed')]
  tables.escrow_transactions = [payment('pending', { status: 'pending' }), payment('unconfirmed', { stripe_charge_id: null })]
  const body = await summary()
  expect(conversions(body)).toBe(0)
  expect(body.funnel.paid).toBe(0)
  expect(body.today.conversions).toBe(0)
})
it('counts multiple confirmed payments on the same day using paid_at', async () => {
  tables.analytics_events = [event()]
  tables.escrow_transactions = [payment('one'), payment('two', { status: 'released' }), payment('three', { paid_at: new Date(2026, 11, 26).toISOString() })]
  const body = await summary()
  expect(body.last7Days.find((day) => day.date === todayKey)?.conversions).toBe(2)
  expect(conversions(body)).toBe(3)
})
it('does not count duplicate analytics payment events as extra conversions', async () => {
  tables.analytics_events = [event('payment_completed'), event('payment_completed')]
  tables.escrow_transactions = [payment('one')]
  expect(conversions(await summary())).toBe(1)
})
it('counts fallback payments only once when the analytics trend query fails', async () => {
  tables.analytics_events = [event()]
  tables.escrow_transactions = [payment('one'), payment('two')]
  trendError = true
  expect(conversions(await summary())).toBe(2)
})
