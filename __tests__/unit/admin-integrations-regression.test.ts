import {renderToStaticMarkup} from 'react-dom/server'
let mockAllowed=true
let mockError=false
const mockRows:Record<string,any[]>={}
const mockChat=jest.fn()
const mockFrom=jest.fn((table:string)=>{
 const q:any={
  select(columns:string){if(/logo_url|search_query|occurred_at/.test(columns))throw Error('Synthetic unknown column');return q},
  eq:()=>q,order:()=>q,limit:()=>q,lt:()=>q,not:()=>q,or:()=>q,gte:()=>q,
  then:(done:any)=>Promise.resolve({data:mockRows[table]??[],count:0,error:mockError?{code:'08006',message:'Synthetic unavailable'}:null}).then(done),
 };return q
})
jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{from:(table:string)=>mockFrom(table)}}))
jest.mock('@/lib/supabase/server',()=>({createAdminClient:()=>({from:(table:string)=>mockFrom(table)})}))
jest.mock('@/lib/admin-auth',()=>({requireAdmin:async()=>{if(!mockAllowed)throw Error('FORBIDDEN');return {userId:'synthetic-admin'}}}))
jest.mock('@/lib/ai/providers',()=>({chat:(...args:any[])=>mockChat(...args)}))
jest.mock('@/lib/notifications/delivery-log',()=>({deliveryLog:{getStats:async()=>({success:0,failed:0,retryExhausted:0})}}))
import {GET as dataQuality} from '@/app/api/admin/data-quality/route'
import {POST as seo} from '@/app/api/admin/seo-insights/route'
import AgentPage from '@/app/admin/agent/page'
import {metrics} from '@/lib/monitoring/metrics'
beforeEach(()=>{mockAllowed=true;mockError=false;Object.keys(mockRows).forEach(k=>delete mockRows[k]);jest.clearAllMocks();mockChat.mockResolvedValue({content:'Synthetic recommendation'})})
it('incomplete providers are detected from categories/location without a logo column',async()=>{
 mockRows.obrtnik_profiles=[{id:'complete',business_name:'Synthetic complete',location_city:'Test city',obrtnik_categories:[{category_id:'category'}]},{id:'missing-category',business_name:'Synthetic',location_city:'Test city',obrtnik_categories:[]},{id:'missing-location',business_name:'Synthetic',location_city:null,obrtnik_categories:[{category_id:'category'}]}]
 const response=await dataQuality();expect(response.status).toBe(200)
 const body=await response.json();expect(body.incompleteCraftworkers.map((p:any)=>p.id)).toEqual(['missing-category','missing-location'])
})
it('data-quality query failure is an error, not empty success',async()=>{mockError=true;expect((await dataQuality()).status).toBe(500)})
it('non-admin reaches neither data-quality nor SEO database reads',async()=>{
 mockAllowed=false;expect((await dataQuality()).status).toBe(403);expect((await seo()).status).toBe(403);expect(mockFrom).not.toHaveBeenCalled();expect(mockChat).not.toHaveBeenCalled()
})
it('empty SEO input never asks the model for invented recommendations',async()=>{
 const response=await seo();expect(response.status).toBe(200);expect((await response.json()).insights).toContain('ni podatkov');expect(mockChat).not.toHaveBeenCalled()
})
it('SEO database failure is explicit and makes no AI request',async()=>{mockError=true;expect((await seo()).status).toBe(500);expect(mockChat).not.toHaveBeenCalled()})
it('SEO uses existing inquiry fields rather than a nonexistent search-query column',async()=>{
 mockRows.povprasevanja=[{title:'Synthetic repair',description:'Synthetic description',kategorija:'other'}]
 expect((await seo()).status).toBe(200);expect(mockChat.mock.calls[0][0][0].content).toContain('Synthetic repair')
})
it('agent query failure renders an error instead of invented zero metrics',async()=>{
 mockError=true;const html=renderToStaticMarkup(await AgentPage());expect(html).toContain('Napaka pri branju podatkov')
})
it('system-health query failure cannot become a healthy zero snapshot',async()=>{mockError=true;await expect(metrics.getSnapshot()).rejects.toMatchObject({code:'08006'})})

it('agent authorization errors propagate before database reads',async()=>{
 mockAllowed=false;await expect(AgentPage()).rejects.toThrow('FORBIDDEN');expect(mockFrom).not.toHaveBeenCalled()
})
