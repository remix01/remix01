/** @jest-environment node */
import { fakeSupabase } from '../helpers/fakeSupabase'

let mockUser = 'customer-1'
let mockRole: string | null = null
const profile = (id: string) => ({ id, full_name: id, email: `${id}@staging.invalid` })
const rows = [
  { id: 'd1', escrow_id: 'e1', parties: ['customer-1', 'partner-1'], opened_by: 'customer-1', opened_by_profile: profile('customer-1'), status: 'open', created_at: '2026-01-01' },
  { id: 'd2', escrow_id: 'e2', parties: ['customer-2', 'partner-1'], opened_by: 'customer-2', opened_by_profile: profile('customer-2'), status: 'open', created_at: '2026-01-01' },
]
jest.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { from: (t: string) => fakeSupabase({ escrow_disputes: rows, profiles: [{ id: mockUser, role: mockRole }] }).client.from(t) },
}))
// Row level security: only the parties see a dispute
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: mockUser } }, error: null }) },
    from: (t: string) => fakeSupabase({ escrow_disputes: rows.filter((r) => r.parties.includes(mockUser)) }).client.from(t),
  }),
}))
import { GET } from '@/app/api/disputes/route'

const list = async (user: string, role: string | null = null) => {
  mockUser = user
  mockRole = role
  const { data } = await (await GET(new Request('http://localhost') as any)).json()
  return data.map((d: any) => [d.id, d.openedBy?.email ?? null])
}

it('shows a dispute to both parties, without the contact of the other one', async () => {
  expect(await list('customer-1')).toEqual([['d1', 'customer-1@staging.invalid']])
  expect(await list('partner-1')).toEqual([['d1', null], ['d2', null]])
  expect(await list('stranger')).toEqual([])
  expect(await list('admin-1', 'admin')).toEqual([['d1', 'customer-1@staging.invalid'], ['d2', 'customer-2@staging.invalid']])
})
