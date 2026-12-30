/** @jest-environment node */
const mockRpc = jest.fn()
const mockRemove = jest.fn()
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { rpc: (...a: any[]) => mockRpc(...a), storage: { from: (bucket: string) => ({ remove: (n: string[]) => mockRemove(bucket, n) }) } },
}))
jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/cron/data-retention/route'

const saved = { ...process.env }
const run = (secret = 'tajno') =>
  GET(new NextRequest('http://localhost/api/cron/data-retention', { headers: { authorization: `Bearer ${secret}` } }))

beforeEach(() => {
  process.env.CRON_SECRET = 'tajno'
  delete process.env.RETENTION_DELETE_ENABLED
  mockRemove.mockReset().mockResolvedValue({ error: null })
  mockRpc.mockReset().mockImplementation(async (name: string) =>
    /unused_inquiry_files/.test(name) ? { data: [{ name: 'unknown/1.jpg' }], error: null }
      : name === 'orphaned_certificates' ? { data: [{ name: 'gone/1.pdf' }], error: null }
        : { data: name === 'run_inquiry_retention' ? { inquiries: 2 } : null, error: null })
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { process.env = { ...saved }; jest.restoreAllMocks() })

it.each([undefined, '', '1', 'TRUE', 'false'])('only counts when the switch is %j', async (value) => {
  if (value !== undefined) process.env.RETENTION_DELETE_ENABLED = value
  expect(await (await run()).json()).toEqual({ ok: true, deleted: false, inquiries: 2, unusedFiles: 1, orphanedCertificates: 1 })
  expect(mockRpc).toHaveBeenCalledWith('run_inquiry_retention', { p_delete: false })
  expect(mockRpc.mock.calls.map(([name]) => name)).toEqual(['run_inquiry_retention', 'unused_inquiry_files', 'orphaned_certificates'])
  expect(mockRemove).not.toHaveBeenCalled()
})

it('deletes inquiries first and then the unused files when switched on', async () => {
  process.env.RETENTION_DELETE_ENABLED = 'true'
  expect((await (await run()).json()).deleted).toBe(true)
  expect(mockRpc.mock.calls.map(([name]) => name)).toEqual(['run_inquiry_retention', 'claim_unused_inquiry_files', 'release_inquiry_file_claims', 'orphaned_certificates'])
  expect(mockRpc.mock.calls[0][1]).toEqual({ p_delete: true })
  expect(mockRemove.mock.calls).toEqual([['inquiry-attachments', ['unknown/1.jpg']], ['certificates', ['gone/1.pdf']]])
})

it('releases the files when storage fails', async () => {
  process.env.RETENTION_DELETE_ENABLED = 'true'
  mockRemove.mockResolvedValue({ error: { message: 'down' } })
  expect((await run()).status).toBe(500)
  expect(mockRpc).toHaveBeenLastCalledWith('release_inquiry_file_claims', { p_names: ['unknown/1.jpg'] })
})

it('stops at an error and touches no files', async () => {
  process.env.RETENTION_DELETE_ENABLED = 'true'
  mockRpc.mockResolvedValue({ data: null, error: { message: 'x' } })
  expect((await run()).status).toBe(500)
  expect(mockRemove).not.toHaveBeenCalled()
})

it('refuses a caller without the secret', async () => {
  expect((await run('napacno')).status).toBe(401)
  expect(mockRpc).not.toHaveBeenCalled()
})

it('never logs file names', async () => {
  await run()
  expect(JSON.stringify((console.log as jest.Mock).mock.calls)).not.toContain('unknown/1.jpg')
})
