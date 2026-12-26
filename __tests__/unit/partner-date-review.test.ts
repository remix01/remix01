import {fakeSupabase} from '../helpers/fakeSupabase'
import {parseDashboardFilters,serializeDashboardFilters} from '@/lib/dashboard/filters'
import {getPartnerDashboardSummary} from '@/lib/partner/dashboard-summary'
let mockDb:ReturnType<typeof fakeSupabase>
const mockCompletion=jest.fn()
const mockCache=jest.fn(async(_key:string,load:()=>Promise<unknown>)=>load())
jest.mock('@/lib/supabase/client',()=>({createClient:()=>mockDb.client}))
jest.mock('@/lib/partner/completion',()=>({getCompletionStatus:(...args:any[])=>mockCompletion(...args)}))
jest.mock('@/lib/cache/strategies',()=>({getOrSetCache:(...args:any[])=>mockCache(...args as [string,()=>Promise<unknown>]),deleteFromCache:jest.fn(),invalidatePattern:jest.fn()}))
const filters=(query:string)=>Reflect.apply(parseDashboardFilters,null,[new URLSearchParams(query),'custom'])
const summary=(query='')=>getPartnerDashboardSummary({userId:'worker',filters:filters(query)})
beforeEach(()=>{
 jest.clearAllMocks();mockCompletion.mockResolvedValue(null)
 const date=(days:number)=>new Date(Date.now()-days*86400000).toISOString()
 mockDb=fakeSupabase({ponudbe:[{id:'old-pending',obrtnik_id:'worker',status:'sent',created_at:date(20)},{id:'old-accepted',obrtnik_id:'worker',status:'accepted',created_at:date(20)},{id:'recent',obrtnik_id:'worker',status:'zavrnjena',created_at:date(1)},{id:'ancient',obrtnik_id:'worker',status:'zavrnjena',created_at:date(50)}],obrtnik_categories:[],ocene:[],povprasevanja:[]})
})
it('default partner dashboard retains old pending and accepted offers',async()=>{
 const result=await summary();expect(result.offers.map(o=>o.id)).toEqual(['old-pending','old-accepted','recent','ancient'])
 expect(result).toMatchObject({activeOffers:1,acceptedOffers:1})
 expect(filters('').dateRange).toBe('custom')
})
it('an explicitly selected seven-day range filters offers but not historical onboarding completion',async()=>{
 const result=await summary('dateRange=7d');expect(result.offers.map(o=>o.id)).toEqual(['recent'])
 expect(mockCompletion).toHaveBeenCalledWith('worker',4)
})
it('an explicitly selected thirty-day range is honored',async()=>{
 expect((await summary('dateRange=30d')).offers.map(o=>o.id)).toEqual(['old-pending','old-accepted','recent'])
})
it('default and explicitly selected dates cannot share a stale cache key',()=>{
 expect(serializeDashboardFilters(filters(''))).not.toBe(serializeDashboardFilters(filters('dateRange=7d')))
})
it('other dashboards keep their existing default and invalid partner ranges do not hide offers',()=>{
 expect(parseDashboardFilters({}).dateRange).toBe('7d');expect(filters('dateRange=invalid').dateRange).toBe('custom')
})
