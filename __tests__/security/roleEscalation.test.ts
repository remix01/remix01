/** @jest-environment node */
import { as, ESCROW, escrowOf, moneyMoves, OTHER_ESCROW, people, resetWorld, world } from './world'
import { POST as refund } from '@/app/api/escrow/refund/route'
import { POST as release } from '@/app/api/escrow/release/route'
import { POST as upgradeUser } from '@/app/api/admin/monetization/upgrade-user/route'
import { EscrowAgent } from '@/lib/agents/escrow-agent/EscrowAgent'
import { MessageBus } from '@/lib/agents/base/MessageBus'
import { checkPermission } from '@/lib/agent/permissions'
import { routeTool, toolRegistry } from '@/lib/agent/tool-router'
import { requireAdmin } from '@/lib/admin-auth'

const { ana, bor, mojster1, mojster2, podpora, finance } = people
beforeEach(() => resetWorld())

const nothingHappened = () => {
  expect(moneyMoves()).toBe(0)
  expect(world.db.writes).toEqual([])
  expect(escrowOf().status).toBe('paid')
}

describe('refund: finance admins only', () => {
  it.each([
    ['a guest', null], ['the customer', ana], ['the craftsman who was paid', mojster1], ['another craftsman', mojster2],
    ['a support admin', podpora], ['a former super admin', bor],
  ])('refuses %s', async (_name, user) => {
    expect((await as(user, refund, { escrowId: ESCROW })).status).toBe(403)
    nothingHappened()
  })

  it('a role that the caller claims has no effect', async () => {
    const claims = { role: 'admin', vloga: 'SUPER_ADMIN', systemRole: 'system', userId: 'finance', isAdmin: true }
    const user = { ...ana, user_metadata: { role: 'super_admin' } } // users can write their own user_metadata
    const res = await as(user, refund, { escrowId: ESCROW, ...claims }, { 'x-user-role': 'admin', 'x-user-id': 'finance' })
    expect(res.status).toBe(403)
    // Not even a role in the signed token is enough: the admin table decides
    expect((await as({ ...ana, app_metadata: { role: 'super_admin' } }, refund, { escrowId: ESCROW })).status).toBe(403)
    nothingHappened()
  })

  it('works for a finance admin, so the refusals above are not a broken route', async () => {
    expect((await as(finance, refund, { escrowId: ESCROW })).status).toBe(200)
    expect(escrowOf().status).toBe('refunded')
  })
})

describe('release: the customer of this payment or a finance admin', () => {
  it.each([
    ['a guest', null, 401],
    ['another customer', bor, 404],
    ['another craftsman', mojster2, 404],
    ['the craftsman who would be paid', mojster1, 403],
    ['a support admin', podpora, 404],
  ])('refuses %s', async (_name, user, status) => {
    expect((await as(user, release, { escrowId: ESCROW, role: 'admin' })).status).toBe(status)
    nothingHappened()
  })

  it('works for the customer, and only for their own payment', async () => {
    expect((await as(ana, release, { escrowId: OTHER_ESCROW })).status).toBe(404)
    expect((await as(ana, release, { escrowId: ESCROW })).status).toBe(200)
    expect([escrowOf().status, escrowOf(OTHER_ESCROW).status]).toEqual(['released', 'paid'])
  })
})

describe('the chat agents', () => {
  const bus = new MessageBus()
  const tell = (action: string, payload: object, userId = 'ana') => bus.send({
    id: 'm', from: 'orchestrator', to: 'escrow', type: 'request', action, payload: payload as any,
    correlationId: 'c', sessionId: 's', userId, timestamp: 0, priority: 'normal',
  })
  beforeEach(() => bus.register(new EscrowAgent()))

  it.each(['captureEscrow', 'releaseEscrow', 'refundEscrow', 'acceptOffer', 'submitOffer', 'escrowStatus'])(
    '%s changes nothing, whoever asks and whatever role is claimed', async (action) => {
      for (const userId of ['ana', 'bor', 'mojster1', 'finance', '']) {
        const res = await tell(action, { escrowId: ESCROW, offerId: ESCROW, inquiryId: ESCROW, amount: 10, message: 'ponudba', reason: 'vrnite denar', role: 'admin' }, userId)
        expect(res.success).toBe(false)
        expect(res.data).toBeUndefined()
      }
      nothingHappened()
    })

  it('knows no action outside its own list', async () => {
    for (const action of ['clearAllData', 'resolveDispute', 'updateUserRole', 'getAuditLog', 'constructor']) {
      expect((await tell(action, { role: 'system' })).success).toBe(false)
    }
    await expect(bus.send({ to: 'admin', action: 'getAuditLog', payload: {} } as any)).rejects.toThrow('not registered')
    nothingHappened()
  })
})

describe('the tool router', () => {
  it.each(Object.keys(toolRegistry))('%s writes nothing for a user, a craftsman or a guest', async (tool) => {
    for (const [userId, userRole] of [['ana', 'user'], ['mojster1', 'partner'], ['x', 'guest'], ['x', 'izmisljena'], ['x', undefined]]) {
      const res = await routeTool(tool, { escrowId: ESCROW, role: 'system' }, { userId, userRole, sessionId: 's' } as any)
      expect(res).toMatchObject({ success: false, code: 403 })
    }
    nothingHappened()
  })

  it('an unknown tool is an error, not a call', async () => {
    for (const tool of ['clearAllData', 'constructor', '__proto__']) {
      expect((await routeTool(tool, {}, { userId: 'ana', userRole: 'admin', sessionId: 's' } as any)).success).toBe(false)
    }
  })
})

describe('roles of tools', () => {
  const check = (tool: string, params: object, id: string, role: any) => checkPermission(tool, params, { user: { id, role } })

  it('a customer cannot use craftsman tools, also with role in the parameters', async () => {
    expect((await check('offer.create', { role: 'admin' }, 'ana', 'user')).allowed).toBe(false)
    expect((await check('escrow.release', { escrowId: ESCROW, role: 'admin' }, 'ana', 'user')).allowed).toBe(false)
  })

  it('a payment is visible to its two parties only', async () => {
    const seen = async (id: string, role: string) => (await check('escrow.getAudit', { transactionId: ESCROW }, id, role)).allowed
    expect(await Promise.all([seen('ana', 'user'), seen('mojster1', 'partner'), seen('bor', 'user'), seen('mojster2', 'partner'), seen('ana', 'guest')]))
      .toEqual([true, true, false, false, false])
  })
})

it('only a super admin changes the plan of a user', async () => {
  for (const user of [null, ana, mojster1, podpora, finance, bor]) {
    expect([401, 403]).toContain((await as(user, upgradeUser, { userId: 'ana', tier: 'pro' })).status)
  }
  expect(world.db.writes).toEqual([])
})

it('nobody is an admin when the admin table cannot be read', async () => {
  world.user = finance
  const from = world.db.client.from
  world.db.client.from = ((t: string) => Object.assign(from(t), { maybeSingle: async () => ({ data: null, error: { message: 'down' } }) })) as any
  await expect(requireAdmin()).rejects.toMatchObject({ status: 403 })
})
