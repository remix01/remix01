import { fakeSupabase } from '../../helpers/fakeSupabase'

let db: ReturnType<typeof fakeSupabase>
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => db.client.from(t) }) }))
jest.mock('@/lib/supabase/client', () => ({ createClient: jest.fn() }))

import * as hitl from '@/lib/ai/patterns/human-in-the-loop'

beforeEach(() => {
  db = fakeSupabase({
    admin_users: [{ id: 1, auth_user_id: 'admin', aktiven: true }, { id: 2, auth_user_id: 'bivsi', aktiven: false }],
    hitl_approvals: [
      { id: 'odprta', status: 'pending', approver_id: null },
      { id: 'dolocena', status: 'pending', approver_id: 'vodja' },
      { id: 'koncana', status: 'approved', approver_id: null },
    ],
  })
})
const status = (id: string) => db.tables.hitl_approvals.find((r) => r.id === id)!.status

describe('HITL authorisation', () => {
  it.each(['tujec', 'bivsi', ''])('refuses %p', async (user) => {
    await expect(hitl.approveRequest('odprta', user)).rejects.toThrow()
    await expect(hitl.rejectRequest('odprta', user)).rejects.toThrow()
    expect(status('odprta')).toBe('pending')
  })

  it('lets an active admin decide an open request once', async () => {
    await hitl.approveRequest('odprta', 'admin')
    expect(status('odprta')).toBe('approved')
    await expect(hitl.rejectRequest('koncana', 'admin')).rejects.toThrow()
  })

  it('reserves a designated request for its approver', async () => {
    await expect(hitl.approveRequest('dolocena', 'admin')).rejects.toThrow()
    await hitl.rejectRequest('dolocena', 'vodja')
    expect(status('dolocena')).toBe('rejected')
  })
})
