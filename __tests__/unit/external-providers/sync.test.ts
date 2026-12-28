/** @jest-environment node */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => db.client.from(t), rpc: (...args: [string, any]) => rpc(...args) } }))

/** What apply_external_provider_edition does. The function itself is tested in __tests__/sql/external_providers_rls.sql. */
const rpc = jest.fn(async (_name: string, a: any): Promise<{ data: number | null; error: { message: string } | null }> => {
  const run = runs().find((r) => r.id === a.p_run_id)!
  const known = stored().filter((r) => r.source === run.source && r.status === 'active').length
  if (!a.p_rows.length || a.p_rows.length * 2 < known) return { data: null, error: { message: `Edition ${a.p_version} has only …` } }
  for (const r of a.p_rows) {
    const row = { ...r, source: run.source, source_url: a.p_source_url, source_version: a.p_version, checked_at: a.p_checked_at }
    const old = stored().find((s) => s.registration_number === r.registration_number)
    if (old) Object.assign(old, row)
    else stored().push(row)
  }
  const gone = stored().filter((r) => r.status === 'active' && r.source_version !== a.p_version)
  gone.forEach((r) => { r.status = 'unknown' })
  Object.assign(run, { status: 'completed', source_version: a.p_version, imported: a.p_rows.length, skipped: a.p_skipped })
  return { data: gone.length, error: null }
})

import { businessNameKey, isLegalEntity, registrationNumber } from '@/lib/external-providers/normalize'
import { categoriesForSkd, skdCode } from '@/lib/external-providers/skd'
import { syncExternalProviders, type RegistryRecord, type RegistrySource } from '@/lib/external-providers/sync'

const record = (n: number, extra: Partial<RegistryRecord> = {}): RegistryRecord => ({
  registrationNumber: `${1000000 + n}000`, businessName: `Sintetika ${n}, d.o.o.`, legalForm: 'Družba z omejeno odgovornostjo d.o.o.',
  skdCode: 'F43.210', city: 'Ljubljana', postalCode: '1000', active: true, ...extra,
})
function source(version: string, records: RegistryRecord[]) {
  return { id: 'test', url: 'https://example.test', latestVersion: jest.fn(async () => version), records: jest.fn(() => records) } satisfies RegistrySource
}
const stored = () => db.tables.external_providers
const runs = () => db.tables.external_provider_sync_runs

beforeEach(() => { rpc.mockClear(); db = fakeSupabase({ external_providers: [], external_provider_sync_runs: [] }) })

it('stores a traceable entry without any personal or contact field', async () => {
  expect(await syncExternalProviders(source('2026-12-01', [record(1)]))).toMatchObject({ status: 'completed', imported: 1, skipped: 0 })
  expect(stored()[0]).toMatchObject({
    registration_number: '1000001', business_name: 'Sintetika 1, d.o.o.', skd_code: '43.210',
    category_slugs: ['elektrika'], city: 'Ljubljana', status: 'active', source: 'test', source_version: '2026-12-01',
  })
  expect(Object.keys(stored()[0]).join()).not.toMatch(/mail|phone|address|user|profile|verified/)
})

it.each<[string, Partial<RegistryRecord>]>([
  ['a sole trader by legal form', { legalForm: 'Samostojni podjetnik posameznik s.p.' }],
  ['a sole trader by name', { businessName: 'Elektro, Oseba Izmišljena s.p.' }],
  ['an unknown legal form', { legalForm: '' }],
  ['another trade', { skdCode: 'I56.110' }],
  ['a branch', { registrationNumber: '1000001001' }],
  ['a bad registration number', { registrationNumber: '12' }],
  ['an unknown place', { city: 'Neznani Kraj', postalCode: null }],
])('does not store %s', async (_, extra) => {
  await syncExternalProviders(source('2026-12-01', [record(2), record(1, extra)]))
  expect(stored().map((r) => r.registration_number)).toEqual(['1000002'])
  expect(runs()[0].skipped).toBe(1)
})

it('is idempotent: one row per business, and the same edition is not read twice', async () => {
  await syncExternalProviders(source('2026-12-01', [record(1), record(1)]))
  const again = source('2026-12-01', [record(1)])
  expect(await syncExternalProviders(again)).toMatchObject({ status: 'unchanged' })
  expect(again.records).not.toHaveBeenCalled()
  expect(stored()).toHaveLength(1)
})

it('retires a closed business and one that is no longer published, and keeps an objection', async () => {
  await syncExternalProviders(source('2026-12-01', [record(1), record(2), record(3), record(4)]))
  stored()[0].suppressed_at = '2026-12-02T00:00:00Z'
  await syncExternalProviders(source('2026-12-15', [record(1), record(2, { active: false }), record(3)]))
  expect(stored().map((r) => r.status)).toEqual(['active', 'inactive', 'active', 'unknown'])
  expect(stored()[0].suppressed_at).toBe('2026-12-02T00:00:00Z')
})

it('records an unreachable source and leaves the entries as they were', async () => {
  await syncExternalProviders(source('2026-12-01', [record(1)]))
  const before = structuredClone(stored())
  const down = { ...source('x', []), latestVersion: async () => { throw new Error('ECONNREFUSED') } }
  await expect(syncExternalProviders(down)).rejects.toThrow('ECONNREFUSED')
  expect(stored()).toEqual(before)
  expect(runs()[1]).toMatchObject({ status: 'failed', error: 'ECONNREFUSED' })
})

it.each<[string, string, number]>([['empty', '2026-12-15', 0], ['truncated', '2026-12-15', 1], ['older', '2026-11-01', 4]])(
  'refuses an %s edition', async (_, version, size) => {
    const all = [1, 2, 3, 4].map((n) => record(n))
    await syncExternalProviders(source('2026-12-01', all))
    await expect(syncExternalProviders(source(version, all.slice(0, size)))).rejects.toThrow('Edition')
    expect(stored().every((r) => r.status === 'active' && r.source_version === '2026-12-01')).toBe(true)
  })

it('writes the whole edition in one call, and records a failed one', async () => {
  await syncExternalProviders(source('1', Array.from({ length: 1200 }, (_, n) => record(n))))
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(db.writes.every((w) => w.table === 'external_provider_sync_runs')).toBe(true)
  rpc.mockResolvedValueOnce({ data: null, error: { message: 'check violation' } })
  await expect(syncExternalProviders(source('2', [record(1)]))).rejects.toThrow('check violation')
  expect(runs()[1]).toMatchObject({ status: 'failed', error: 'External providers: check violation' })
})

it('stops calling the source after three attempts a day', async () => {
  for (const v of ['1', '2', '3']) await syncExternalProviders(source(v, [record(1)]))
  const fourth = source('4', [record(1)])
  expect(await syncExternalProviders(fourth)).toEqual({ status: 'daily_limit' })
  expect(fourth.latestVersion).not.toHaveBeenCalled()
})

it('does not overlap with a running sync', async () => {
  db = fakeSupabase({ external_providers: [], external_provider_sync_runs: [{ id: 'r', source: 'test', status: 'running', started_at: new Date().toISOString() }] },
    { external_provider_sync_runs: 'source' })
  expect(await syncExternalProviders(source('1', [record(1)]))).toEqual({ status: 'already_running' })
})

describe('rules', () => {
  it('reads activity codes of SKD 2025, not of SKD 2008', () => {
    expect(categoriesForSkd('43.410')).toEqual(['stresna-dela'])
    expect(categoriesForSkd('43.910')).toEqual([])
    expect(['F43.210', '43.210', '43210', '43.21', ''].map(skdCode)).toEqual(['43.210', '43.210', '43.210', null, null])
  })
  it('recognises the same business', () => {
    expect(businessNameKey('ELEKTRO ŠTRUKELJ, elektroinštalacije, d.o.o.')).toBe(businessNameKey('Elektro Štrukelj d. o. o.'))
    expect([registrationNumber('1234567000'), registrationNumber('1234567'), registrationNumber('1234567001')]).toEqual(['1234567', '1234567', null])
  })
  it('accepts companies only', () => {
    expect(isLegalEntity('d.o.o.', 'Sintetika d.o.o.')).toBe(true)
    expect(isLegalEntity('Zadruga z.o.o.', 'Sintetika z.o.o.')).toBe(true)
    expect(isLegalEntity('d.o.o.', 'Elektro s. p.')).toBe(false)
  })
})
