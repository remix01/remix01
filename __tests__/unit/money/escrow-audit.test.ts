/** @jest-environment node */
/** Every change of a payment leaves one entry with who, from, to, how much and the event of Stripe; a refused change leaves none. */
import { fakeSupabase } from '../../helpers/fakeSupabase'

let mockDb: ReturnType<typeof fakeSupabase>
let mockAudit: null | (() => any)
/** Something that happens between our read and our write */
let mockBetween: null | (() => void)
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t: string) => {
  const query = mockDb.client.from(t)
  if (t === 'escrow_audit_log' && mockAudit) return { insert: mockAudit }
  const { update } = query
  query.update = (row: object) => (mockBetween?.(), update(row))
  return query
} } }))

import { ALLOWED_ESCROW_TRANSITIONS, updateEscrowStatus, type EscrowStatus } from '@/lib/escrow'

const escrow = () => mockDb.tables.escrow_transactions[0]
const trail = () => mockDb.tables.escrow_audit_log
const change = (newStatus: EscrowStatus, over = {}) => updateEscrowStatus({ transactionId: 'e1', newStatus, actor: 'customer', actorId: 'ana', ...over })
const states = Object.keys(ALLOWED_ESCROW_TRANSITIONS) as EscrowStatus[]

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockAudit = mockBetween = null
  mockDb = fakeSupabase({ escrow_transactions: [{ id: 'e1', status: 'paid', amount_total_cents: 10000 }, { id: 'e2', status: 'paid', amount_total_cents: 5000 }], escrow_audit_log: [] })
})

it('records who changed what, the amount and the event', async () => {
  await change('disputed', { stripeEventId: 'evt_1', metadata: { reason: 'Delo ni dokončano' } })
  expect(trail()).toHaveLength(1)
  expect(trail()[0]).toMatchObject({
    transaction_id: 'e1', action: 'disputed', old_state: { status: 'paid', actor: 'customer' },
    new_state: { status: 'disputed', actor: 'customer', actor_id: 'ana', amount_cents: 10000, stripe_event_id: 'evt_1', reason: 'Delo ni dokončano' },
  })
  expect(mockDb.tables.escrow_transactions[1].status).toBe('paid')
})

it.each(states.flatMap((from) => states.filter((to) => to !== from && !ALLOWED_ESCROW_TRANSITIONS[from].includes(to)).map((to) => [from, to])))(
  'refuses %s -> %s and records nothing', async (from, to) => {
    escrow().status = from
    await expect(change(to)).rejects.toThrow('Invalid transition')
    expect([escrow().status, trail()]).toEqual([from, []])
  })

it('a closed payment stays closed', () => {
  for (const closed of ['released', 'refunded', 'cancelled'] as const) expect(ALLOWED_ESCROW_TRANSITIONS[closed]).toEqual([])
})

it('the slower of two changes fails and records nothing', async () => {
  mockBetween = () => { escrow().status = 'releasing' }
  await expect(change('disputed')).rejects.toThrow('Concurrent modification')
  expect([escrow().status, trail()]).toEqual(['releasing', []])
})

it('a payment that does not exist is an error', async () => {
  await expect(change('disputed', { transactionId: 'missing' })).rejects.toThrow('not found')
  expect(mockDb.writes).toEqual([])
})

it.each([['returns an error', async () => ({ error: { message: 'trail is down' } })], ['throws', async () => { throw new Error('trail is down') }]])(
  'a trail that %s does not stop the payment, but is reported', async (_name, insert) => {
    mockAudit = insert
    await change('disputed')
    expect(escrow().status).toBe('disputed')
    expect(jest.mocked(console.error).mock.calls.flat().map(String).join(' ')).toMatch(/AUDIT LOG FAIL.*trail is down/)
  })
