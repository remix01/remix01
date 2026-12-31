/** @jest-environment node */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: any
const mockSend = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (table: string) => mockDb.client.from(table) } }))
jest.mock('@/lib/monitoring/alerting', () => ({ alerting: { send: (alert: any) => mockSend(alert) } }))

import { alertOnBudgets } from '@/lib/ai/budget-alerts'

const NOW = new Date('2027-01-15T10:00:00Z')
const period = (scope: string, kind: string, starts_on: string, cost_usd: number, reserved_usd = 0) => ({ scope, period: kind, starts_on, cost_usd, reserved_usd })
const sent = () => mockSend.mock.calls.map(([a]) => [a.metadata.budget, a.metadata.threshold, a.severity])

const previous = process.env.AI_BUDGET_MODE
afterAll(() => { if (previous === undefined) delete process.env.AI_BUDGET_MODE; else process.env.AI_BUDGET_MODE = previous })
beforeEach(() => {
  process.env.AI_BUDGET_MODE = 'measure'
  mockDb = fakeSupabase({ ai_budget_periods: [], ai_guest_budget: [], alert_log: [] })
  // As the real one, which records the alert; the fake database reads a JSON path as a column
  mockSend.mockReset().mockImplementation(async ({ type, metadata }) => {
    mockDb.tables.alert_log.push({ alert_type: type, 'metadata->>budget': metadata.budget, 'metadata->threshold': metadata.threshold })
  })
})

it.each([[12.4, undefined], [12.5, 50], [22.5, 90], [25, 100], [40, 100]])('%f of 25 USD today: threshold %s', async (cost, threshold) => {
  mockDb.tables.ai_budget_periods.push(period('users', 'day', '2027-01-15', cost))
  await alertOnBudgets(NOW)
  expect(sent()).toEqual(threshold ? [['users/day/2027-01-15', threshold, threshold === 50 ? 'warn' : 'critical']] : [])
})

it('sends each threshold once, and the next one again', async () => {
  mockDb.tables.ai_budget_periods.push(period('system', 'month', '2027-01-01', 6, 5))
  await alertOnBudgets(NOW)
  await alertOnBudgets(NOW)
  expect(sent()).toEqual([['system/month/2027-01-01', 50, 'warn']])
  mockDb.tables.ai_budget_periods[0].cost_usd = 14
  await alertOnBudgets(NOW)
  mockDb.tables.ai_budget_periods[0].reserved_usd = 0 // back under 90 %
  await alertOnBudgets(NOW)
  expect(sent().map(([, threshold]) => threshold)).toEqual([50, 90])
})

it('adds up the days of guests and does not mix day and month on the first', async () => {
  mockDb.tables.ai_guest_budget.push({ day: '2027-01-02', cost_usd: 9, reserved_usd: 0 }, { day: '2027-01-15', cost_usd: 1, reserved_usd: 0.5 }, { day: '2026-12-31', cost_usd: 50, reserved_usd: 0 })
  await alertOnBudgets(NOW)
  expect(sent()).toEqual([['guests/month/2027-01-01', 50, 'warn']])

  mockSend.mockClear()
  mockDb.tables.ai_guest_budget = []
  mockDb.tables.ai_budget_periods.push(period('users', 'day', '2027-02-01', 13), period('users', 'month', '2027-02-01', 13))
  await alertOnBudgets(new Date('2027-02-01T10:00:00Z'))
  expect(sent()).toEqual([['users/day/2027-02-01', 50, 'warn']])
})

it('does nothing when budgets are off', async () => {
  process.env.AI_BUDGET_MODE = 'off'
  mockDb.tables.ai_budget_periods.push(period('users', 'day', '2027-01-15', 25))
  expect(await alertOnBudgets(NOW)).toBe(0)
  expect(mockSend).not.toHaveBeenCalled()
})
