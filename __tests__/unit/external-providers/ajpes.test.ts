/** @jest-environment node */
import { deflateRawSync } from 'node:zlib'

jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: () => { throw new Error('database used') } } }))
jest.mock('@/lib/cache/redis-client', () => ({ getRedis: () => null }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/cron/external-providers-sync/route'
import { ajpesSource, parseCompanies } from '@/lib/external-providers/ajpes'

const HEADER = 'MATICNA;POPOLNO_IME;OBLIKA_SIF;OBLIKA;GLAVNA_DEJAVNOST_SKD;NASELJE;POSTNA_STEVILKA;POSTNI_KRAJ;ST_DAVCNA;ZBRISANO'
const line = (extra: Partial<Record<'name' | 'form' | 'deleted', string>> = {}) =>
  `1000001000;"${extra.name ?? 'Sintetika; ""Šola"", d.o.o.'}";${extra.form ?? '103'};Družba z omejeno odgovornostjo d.o.o.;43.210;Ljubljana;1000;Ljubljana;99999999;${extra.deleted ?? 'N'}`

function zip(text: string | Buffer) {
  const name = Buffer.from('prs.csv')
  const data = deflateRawSync(Buffer.from(text as string))
  const local = Buffer.alloc(30)
  local.write('PK\x03\x04', 'latin1'); local.writeUInt16LE(name.length, 26)
  const entry = Buffer.alloc(46)
  entry.write('PK\x01\x02', 'latin1'); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1'); end.writeUInt32LE(30 + name.length + data.length, 16)
  return Buffer.concat([local, name, data, entry, name, end]).toString('base64')
}
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
async function read() {
  const out = []
  for await (const r of ajpesSource('test-key').records('')) out.push(r)
  return out
}

const saved = { ...process.env }
let fetchMock: jest.SpyInstance
beforeEach(() => {
  fetchMock = jest.spyOn(globalThis, 'fetch')
  for (const level of ['log', 'info', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { process.env = { ...saved }; jest.restoreAllMocks() })

it('reads the packed file and takes over only the listed fields', async () => {
  fetchMock.mockResolvedValue(answer({ status: 2000, message: 'OK', payload: zip(`\uFEFF${HEADER}\r\n${line()}\r\n`) }))
  expect(await read()).toEqual([{
    registrationNumber: '1000001000', businessName: 'Sintetika; "Šola", d.o.o.', legalForm: 'Družba z omejeno odgovornostjo d.o.o.',
    skdCode: '43.210', city: 'Ljubljana', postalCode: '1000', active: true,
  }])
  expect(fetchMock).toHaveBeenCalledWith('https://www.ajpes.si/restHVD_PRS/csv',
    expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ API_KEY: 'test-key' }) }))
})

it('repeats after a temporary failure', async () => {
  fetchMock.mockResolvedValueOnce(answer({}, 503)).mockResolvedValue(answer({ status: 2000, payload: zip(`${HEADER}\n${line()}`) }))
  expect(await read()).toHaveLength(1)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it.each<[string, unknown, RegExp]>([
  // The real answer repeats the key; it must not get into our records
  ['a refused key', { status: 4032, message: 'Neveljaven API ključ: test-key', payload: null }, /status 4032$/],
  ['something other than a ZIP', { status: 2000, payload: 'YWJj' }, /ZIP/],
  ['other columns', { status: 2000, payload: zip('A;B\n1;2') }, /no column MATICNA.*it has A, B/],
])('stops at %s', async (_, body, message) => {
  fetchMock.mockResolvedValue(answer(body))
  await expect(read()).rejects.toThrow(message)
})

it.each([
  ['a quote that never closes', [line(), line().replace('d.o.o."', 'd.o.o.')], /quote is not closed/],
  ['a row that swallowed the next one', [line().replace('d.o.o."', 'd.o.o.'), line(), line()], /row 2 has/],
])('refuses a file with %s instead of leaving out the rest', (_, rows, message) => {
  expect(() => [...parseCompanies([HEADER, ...rows].join('\n'))]).toThrow(message)
})

it('marks deleted and closing companies as inactive and leaves out branches', () => {
  const rows = [line({ deleted: 'D' }), line({ name: 'Sintetika d.o.o. - v stečaju' }), line({ form: '801' })]
  expect([...parseCompanies([HEADER, ...rows].join('\n'))].map((r) => r.active)).toEqual([false, false])
})

describe('cron', () => {
  const run = (secret: string) => GET(new NextRequest('http://localhost/', { headers: { authorization: `Bearer ${secret}` } }))
  beforeEach(() => { process.env.CRON_SECRET = 'tajno'; delete process.env.EXTERNAL_PROVIDERS_SYNC_ENABLED; delete process.env.AJPES_HVD_API_KEY })

  it('does nothing by default', async () => {
    expect(await (await run('tajno')).json()).toEqual({ ok: true, skipped: true, reason: 'disabled' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('refuses a caller without the secret, and fails without a key', async () => {
    process.env.EXTERNAL_PROVIDERS_SYNC_ENABLED = 'true'
    expect((await run('napacno')).status).toBe(401)
    expect((await run('tajno')).status).toBe(500)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
