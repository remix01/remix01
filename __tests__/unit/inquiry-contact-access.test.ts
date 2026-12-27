/** @jest-environment node */
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

type Row = Record<string, any>
const tables: Record<string, Row[]> = {}

// Returns only the selected columns, as the database does
function query(table: string) {
  let rows = [...(tables[table] ?? [])]
  let columns = '*'
  const pick = (row: Row) =>
    columns === '*' ? row : Object.fromEntries(columns.split(',').map((c) => c.trim()).filter((c) => c in row).map((c) => [c, row[c]]))
  const q: any = {
    select: (c = '*') => { columns = c; return q },
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q },
    in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q },
    order: () => q,
    update: () => q,
    insert: async () => ({ error: null }),
    single: async () => ({ data: rows[0] ? pick(rows[0]) : null, error: null }),
    maybeSingle: async () => ({ data: rows[0] ? pick(rows[0]) : null, error: null }),
    then: (resolve: any) => resolve({ data: rows.map(pick), error: null }),
  }
  return q
}

const getUser = jest.fn(async () => ({ data: { user: { id: 'mojster-1' } }, error: null }))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (table: string) => query(table) } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser }, from: (table: string) => query(table) }) }))
jest.mock('@/lib/supabase-partner', () => ({ getPartner: async () => ({ id: 'mojster-1' }) }))
jest.mock('@/lib/resend', () => ({ getResendClient: () => null, getDefaultFrom: () => '', resolveEmailRecipients: (to: string) => ({ to }) }))
const enqueue = jest.fn(async (..._args: any[]) => undefined)
jest.mock('@/lib/jobs/queue', () => ({ enqueue: (...args: any[]) => enqueue(...args) }))
jest.mock('@/lib/notifications', () => ({ sendNotification: jest.fn(async () => undefined) }))
jest.mock('@/lib/push-notifications', () => ({ sendPushToObrtnikiByCategory: jest.fn(async () => undefined) }))

import { NextRequest } from 'next/server'
import { INQUIRY_COLUMNS } from '@/lib/dal/inquiry-columns'
import { getOwnLocationNotes } from '@/lib/dal/povprasevanja'
import { getAcceptedContactsAction } from '@/app/actions/ponudbe'
import { createPonudba } from '@/lib/dal/ponudbe'
import { GET as listAssigned } from '@/app/api/obrtnik/povprasevanja/route'
import { GET as getAssigned } from '@/app/api/partner/povprasevanja/[id]/route'

const HIDDEN = ['stranka_email', 'stranka_telefon', 'location_notes', 'attachments', 'admin_opomba', 'lead_fingerprint', 'lat', 'lng']
const columns = INQUIRY_COLUMNS.split(',').map((c) => c.trim())
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

const inquiry = {
  id: 'pov-1', narocnik_id: 'narocnik-1', obrtnik_id: 'mojster-1', title: 'Streha', location_city: 'Kranj', status: 'dodeljeno',
  stranka_email: 'gost@example.com', stranka_telefon: '+38641000000', location_notes: 'Koda za vhod 1234',
  attachments: ['slika.jpg'], admin_opomba: 'interno', lead_fingerprint: 'abc', lat: 46.2, lng: 14.3,
}

beforeEach(() => {
  enqueue.mockClear()
  tables.povprasevanja = [inquiry]
  tables.obrtnik_profiles = [{ id: 'mojster-1' }]
  tables.ponudbe = [{ id: 'pon-1', povprasevanje_id: 'pov-1', obrtnik_id: 'mojster-1', status: 'poslana' }]
})

describe('columns open to user sessions', () => {
  it('hold no contact, exact location, attachments or internal data', () => {
    expect(columns.filter((c) => HIDDEN.includes(c))).toEqual([])
    expect(columns).toEqual(expect.arrayContaining(['title', 'description', 'location_city', 'category_id', 'urgency', 'budget_min', 'budget_max', 'created_at', 'status']))
  })

  it('are exactly the columns the migration grants, after the table grant is revoked', () => {
    const sql = read('supabase/' + ['migrations', 'migrations_after_release']
      .flatMap((dir) => readdirSync(join(process.cwd(), 'supabase', dir)).map((file) => `${dir}/${file}`))
      .find((file) => file.endsWith('_restrict_inquiry_columns.sql')))
    const revoke = sql.indexOf('REVOKE SELECT ON public.povprasevanja FROM anon, authenticated;')
    const grant = /GRANT SELECT \(([^)]+)\) ON public\.povprasevanja TO anon, authenticated;/.exec(sql)!
    expect(revoke).toBeGreaterThan(-1)
    expect(grant.index).toBeGreaterThan(revoke)
    expect(grant[1].split(',').map((c) => c.trim()).sort()).toEqual([...columns].sort())
  })

  it('are the only ones in the status broadcast', () => {
    const sql = read('supabase/migrations/20261227170000_inquiry_broadcast_columns.sql')
    const sent = [...sql.matchAll(/'(\w+)', p_row\.(\w+)/g)].map((m) => m[2])
    expect(sent.sort()).toEqual([...columns].sort())
    expect(sql).not.toMatch(/broadcast_changes/)
  })

  it('are named by every embedded read of an inquiry', () => {
    const files = (dir: string): string[] => readdirSync(join(process.cwd(), dir)).flatMap((name) => {
      const path = `${dir}/${name}`
      return statSync(join(process.cwd(), path)).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : []
    })
    const offenders = ['app', 'lib', 'components', 'hooks'].flatMap(files).filter((f) => /povprasevanja(![a-z_]+)?\(\s*\*/.test(read(f)))
    expect(offenders).toEqual([])
    for (const dal of ['povprasevanja', 'jobs', 'ponudbe', 'obrtniki']) {
      expect(read(`lib/dal/${dal}.ts`)).not.toMatch(/from\('povprasevanja'\)\s*\.select\([`']\s*\*/)
    }
  })
})

describe('craftsman routes', () => {
  const list = async () => (await (await listAssigned(new NextRequest('https://liftgo.net/api/obrtnik/povprasevanja'))).json()).inquiries[0]
  const detail = async () => (await (await getAssigned(new Request('https://liftgo.net'), { params: Promise.resolve({ id: 'pov-1' }) })).json()).data

  it('give no contact before the offer is accepted', async () => {
    for (const row of [await list(), await detail()]) {
      expect(row).toMatchObject({ id: 'pov-1', title: 'Streha', stranka_email: null, stranka_telefon: null })
      expect(JSON.stringify(row)).not.toMatch(/gost@|38641|1234|slika|interno/)
    }
  })

  it('give the contact, and nothing else hidden, once it is accepted', async () => {
    tables.ponudbe[0].status = 'sprejeta'
    for (const row of [await list(), await detail()]) {
      expect(row).toMatchObject({ stranka_email: 'gost@example.com', stranka_telefon: '+38641000000' })
      expect(JSON.stringify(row)).not.toMatch(/1234|slika|interno/)
    }
  })

  it("do not give it for another craftsman's accepted offer", async () => {
    tables.ponudbe[0] = { ...tables.ponudbe[0], obrtnik_id: 'mojster-2', status: 'sprejeta' }
    expect((await list()).stranka_email).toBeNull()
    expect((await detail()).stranka_email).toBeNull()
  })
})

describe('contacts on the craftsman offers page', () => {
  it('are empty until the offer is accepted, and for offers of others', async () => {
    expect(await getAcceptedContactsAction(['pov-1'])).toEqual({})
    tables.ponudbe[0] = { ...tables.ponudbe[0], obrtnik_id: 'mojster-2', status: 'sprejeta' }
    expect(await getAcceptedContactsAction(['pov-1'])).toEqual({})
  })

  it('come from the inquiry, or from the profile of a signed-in customer', async () => {
    tables.ponudbe[0].status = 'sprejeta'
    tables.profiles = [{ id: 'narocnik-1', email: 'racun@example.com', phone: '+38631000000' }]
    expect(await getAcceptedContactsAction(['pov-1'])).toEqual({ 'pov-1': { email: 'gost@example.com', phone: '+38641000000' } })
    tables.povprasevanja = [{ ...inquiry, stranka_email: null, stranka_telefon: null }]
    expect(await getAcceptedContactsAction(['pov-1'])).toEqual({ 'pov-1': { email: 'racun@example.com', phone: '+38631000000' } })
  })

  it('are empty without a session', async () => {
    tables.ponudbe[0].status = 'sprejeta'
    getUser.mockResolvedValueOnce({ data: { user: null }, error: null } as any)
    expect(await getAcceptedContactsAction(['pov-1'])).toEqual({})
  })
})

it('returns the location note to its owner only', async () => {
  expect(await getOwnLocationNotes('pov-1', 'narocnik-1')).toBe('Koda za vhod 1234')
  expect(await getOwnLocationNotes('pov-1', 'mojster-1')).toBeNull()
})

it('still emails the customer about a new offer, without showing the craftsman the address', async () => {
  tables.ponudbe = [{ id: 'pon-1', obrtnik_id: 'mojster-1' }]
  const offer = { id: 'pon-1', obrtnik_id: 'mojster-1', povprasevanje: { id: 'pov-1', narocnik_id: 'narocnik-1' }, obrtnik: { profile: { full_name: 'Mojster' } } }
  const server = jest.requireMock('@/lib/supabase/server')
  const original = server.createClient
  server.createClient = async () => ({ from: () => ({ insert: () => ({ select: () => ({ maybeSingle: async () => ({ data: offer, error: null }) }) }) }) })
  try {
    const result = await createPonudba({} as any)
    expect(enqueue.mock.calls[0]).toMatchObject(['sendEmail', { to: 'gost@example.com', template: 'marketplace_offer_received' }])
    expect(JSON.stringify(result)).not.toContain('gost@')
  } finally {
    server.createClient = original
  }
})
