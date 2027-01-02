/** @jest-environment node */
/**
 * The same action many times at once. The in-memory database applies each conditional update as one
 * step, as Postgres does. The lock in accept_ponudba exists only in SQL and is tested against a real
 * local Postgres: __tests__/sql/accept_ponudba_race.sh. AI quotas: __tests__/unit/ai/quota-guard.test.ts.
 */
import { as, ESCROW, escrowOf, moneyMoves, people, resetWorld, stripe, world } from './world'
import { POST as refund } from '@/app/api/escrow/refund/route'
import { POST as release } from '@/app/api/escrow/release/route'
import { refundEscrow, releaseEscrow } from '@/lib/services/escrowSettlement'

const { ana, finance } = people
beforeEach(() => resetWorld())
const times = <T,>(n: number, call: () => Promise<T>) => Promise.all(Array.from({ length: n }, call))

it('pays once when the customer confirms five times at once', async () => {
  const results = await times(5, () => as(ana, release, { escrowId: ESCROW }))
  expect(results.filter((r) => r.status === 200)).toHaveLength(1)
  expect(results.filter((r) => r.status >= 400)).toHaveLength(4)
  expect(stripe.transfers.create).toHaveBeenCalledTimes(1)
  expect(escrowOf().status).toBe('released')
  expect(world.db.tables.commission_logs).toHaveLength(1)
})

it('refunds once when two admins press the button together', async () => {
  const results = await times(3, () => as(finance, refund, { escrowId: ESCROW }))
  expect(results.filter((r) => r.status === 200)).toHaveLength(1)
  expect(stripe.refunds.create).toHaveBeenCalledTimes(1)
  expect(escrowOf().status).toBe('refunded')
})

it.each([['release', 'refund'], ['refund', 'release']])('%s and %s at once: the money goes one way', async (first) => {
  const pay = () => releaseEscrow(ESCROW, 'paid', { actor: 'customer', actorId: 'ana', reason: 'x' })
  const giveBack = () => refundEscrow(ESCROW, 'paid', { actor: 'admin', actorId: 'finance', reason: 'x' })
  const settled = await Promise.allSettled(first === 'release' ? [pay(), giveBack()] : [giveBack(), pay()])
  expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(moneyMoves()).toBe(1)
  expect(escrowOf().status).toBe(first === 'release' ? 'released' : 'refunded')
})

it('a reader sees the old or the new status or that it is being processed, and no transfer without a claim', async () => {
  const seen: string[] = []
  stripe.transfers.create.mockImplementation(async () => { seen.push(escrowOf().status); return { id: 'tr_1' } })
  seen.push(escrowOf().status)
  await as(ana, release, { escrowId: ESCROW })
  seen.push(escrowOf().status)
  expect(seen).toEqual(['paid', 'releasing', 'released'])
})
