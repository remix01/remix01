import { fakeSupabase } from '../helpers/fakeSupabase'
import { toCanonicalLeadStatus, toLegacyInquiryStatus } from '@/lib/lead-status'
import { normalizeDashboardStatus } from '@/lib/dashboard/filters'
import { canTransitionPonudba } from '@/lib/state/ponudbe-status'
import { POST } from '@/app/api/reviews/create/route'
import { PATCH } from '@/app/api/partner/availability/route'
import { getPartnerDesktopNav } from '@/components/partner/nav-config'

let db: ReturnType<typeof fakeSupabase>
let actor = 'customer'
jest.mock('@/lib/supabase/server', () => ({
  createClient: () => ({ auth: { getUser: () => ({ data: { user: { id: actor } } }) } }),
  createAdminClient: () => db.client,
}))
jest.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { from: (t:string) => db.client.from(t) } }))
jest.mock('@/lib/services/canonicalWriteGateway', () => ({ canonicalWriteGateway: { appendNotification: jest.fn() } }))

test.each(['odprto','dodeljeno','v_teku','v_izvedbi','sporno','ocenjeno','arhivirano','zakljuceno','preklicano'])('%s survives dashboard filter', status => {
  expect(toLegacyInquiryStatus(normalizeDashboardStatus(status)!)).toBe(status)
})
test('unknown is never open', () => expect(toCanonicalLeadStatus('future')).not.toBe('new'))
test('legacy offer transitions', () => expect(canTransitionPonudba('sent','accepted')).toBe(true))
test('START opens offers', () => expect(getPartnerDesktopNav('start').find(x => x.label==='Ponudbe')?.href).toBe('/partner-dashboard?tab=offers'))

test.each([true,false])('availability respects suspension %s', async suspended => {
  actor = 'worker'
  db = fakeSupabase({ profiles:[{id:actor,role:'obrtnik',is_suspended:suspended}], obrtnik_profiles:[{id:actor,is_available:false,is_verified:false}] })
  const res = await PATCH({json:async()=>({is_available:true,is_verified:true})} as any)
  expect(res.status).toBe(suspended?403:200)
  expect(db.tables.obrtnik_profiles[0]).toMatchObject({is_available:!suspended,is_verified:false})
})
test.each([
  ['customer','worker','sprejeta','zakljuceno',200],
  ['customer','worker','accepted','zakljuceno',200],
  ['other','worker','sprejeta','zakljuceno',403],
  ['customer','other','sprejeta','zakljuceno',403],
  ['customer','worker','zavrnjena','zakljuceno',409],
  ['customer','worker','sprejeta','sporno',409],
])('review %s %s %s %s', async (user,worker,status,state,expected) => {
  actor = String(user)
  db = fakeSupabase({ponudbe:[{id:'offer',obrtnik_id:'worker',status,povprasevanja:{narocnik_id:'customer',obrtnik_id:'worker',status:state}}]})
  const res = await POST(new Request('http://localhost',{method:'POST',body:JSON.stringify({ponudba_id:'offer',obrtnik_id:worker,rating:5})}))
  expect(res.status).toBe(expected)
  expect(db.writes.length).toBe(expected===200?1:0)
})
