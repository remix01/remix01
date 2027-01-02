/** @jest-environment node */
/** The disputes of the administrator come from the escrow, not from the old table job. */
import { fakeSupabase } from '../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
let mockUser: { id: string } | null
const mockTables: string[] = []
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => {
  mockTables.push(t)
  const q = mockDb.client.from(t) as any
  q.or = () => q
  return q
} } }))
jest.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: mockUser } }) } }) }))
jest.mock('@/lib/escrow', () => ({ writeAuditLog: jest.fn() }))
import { GET as details } from '@/app/api/admin/disputes/[jobId]/details/route'
import { GET as list } from '@/app/api/admin/disputes/route'

const ESCROW = '00000000-0000-4000-8000-0000000000e1'
const PLAIN = '00000000-0000-4000-8000-0000000000e2'
const get = async (jobId = ESCROW) => {
  const res = await details({} as any, { params: Promise.resolve({ jobId }) })
  return { status: res.status, body: await res.json() }
}
const message = (id: string, sender_id: string, receiver_id: string, text: string, povprasevanje_id = 'p1') =>
  ({ id, povprasevanje_id, sender_id, receiver_id, message: text, created_at: `2027-01-0${id.slice(1)}` })

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockTables.length = 0
  mockUser = { id: 'admin' }
  const escrow = { status: 'disputed', amount_total_cents: 12050, commission_cents: 1205, payout_cents: 10845, user_id: 'ana', partner_id: 'bor', customer_email: 'ana@staging.invalid', inquiry_id: 'p1' }
  mockDb = fakeSupabase({
    admin_users: [{ id: 'x', auth_user_id: 'admin', aktiven: true, vloga: 'MODERATOR' }],
    escrow_transactions: [{ id: ESCROW, ...escrow }, { id: PLAIN, ...escrow, status: 'paid' }],
    escrow_disputes: [{ escrow_id: ESCROW, reason: 'Delo ni končano', description: 'Manjkajo ploščice', status: 'open', opened_by_role: 'narocnik', created_at: '2027-01-01' }],
    povprasevanja: [{ id: 'p1', title: 'Kopalnica', narocnik_id: 'ana' }],
    profiles: [{ id: 'ana', full_name: 'Ana Novak' }],
    obrtnik_profiles: [{ id: 'bor', business_name: 'Bor d.o.o.' }],
    // Newest first, as the database is asked for them
    sporocila: [
      message('m4', 'cene', 'ana', 'Ponudba drugega mojstra'),
      message('m3', 'ana', 'bor', 'Ni končano'),
      message('m2', 'bor', 'ana', 'Drugo povpraševanje', 'p2'),
      message('m1', 'bor', 'ana', 'Končano'),
    ],
  })
})

it('shows the money, the reason and only the messages of both parties about this request', async () => {
  const { status, body } = await get()
  expect(status).toBe(200)
  expect(body).toEqual({
    messages: [
      { id: 'm1', sender: 'Bor d.o.o.', body: 'Končano', isBlocked: false, sentAt: '2027-01-01' },
      { id: 'm3', sender: 'Ana Novak', body: 'Ni končano', isBlocked: false, sentAt: '2027-01-03' },
    ],
    messagesComplete: true,
    violations: [],
    payment: { amount: 120.5, platformFee: 12.05, status: 'disputed' },
    dispute: { reason: 'Delo ni končano', description: 'Manjkajo ploščice', status: 'open', openedBy: 'narocnik', createdAt: '2027-01-01' },
  })
  expect(mockTables).not.toContain('job')
})

it('knows the customer of an older escrow from the request', async () => {
  mockDb.tables.escrow_transactions[0].user_id = null
  expect((await get()).body.messages.map((m: any) => m.sender)).toEqual(['Bor d.o.o.', 'Ana Novak'])
})

it('says when messages can be missing', async () => {
  mockDb.tables.escrow_transactions[0].partner_id = null
  expect((await get()).body).toMatchObject({ messages: [], messagesComplete: false })
})

it('opens no conversation without a dispute, and no invalid id reaches the database', async () => {
  expect((await get(PLAIN)).status).toBe(404)
  mockTables.length = 0
  for (const id of ['j1', `${ESCROW},id.neq.x`, '']) expect((await get(id)).status).toBe(404)
  expect(mockTables).toEqual(['admin_users', 'admin_users', 'admin_users'])
  expect(mockTables).not.toContain('sporocila')
})

it('is only for administrators', async () => {
  mockUser = { id: 'ana' }
  expect(await get()).toEqual({ status: 403, body: { error: 'Forbidden' } })
  mockUser = null
  expect(await get()).toEqual({ status: 401, body: { error: 'Unauthorized' } })
  expect(mockTables).not.toContain('escrow_transactions')
})

it('lists unresolved disputes with the id that the details accept', async () => {
  const rows = await (await list()).json()
  expect(rows).toEqual([expect.objectContaining({ id: ESCROW, jobId: ESCROW, jobTitle: 'Kopalnica', amount: 120.5, platformFee: 12.05, disputeReason: 'Delo ni končano', craftworker: { name: 'Bor d.o.o.', email: '' } })])
  expect((await get(rows[0].jobId)).status).toBe(200)
  expect(mockTables).not.toContain('job')
})
