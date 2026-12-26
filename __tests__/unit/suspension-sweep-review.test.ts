import {NextRequest} from 'next/server'
import {GET} from '@/app/api/cron/notification-sweep/route'
let mockSuspended=true
let mockProfileError=false
let mockRole:string|null='obrtnik'
const mockAppend=jest.fn()
const mockCalls:string[]=[]
jest.mock('@/lib/cron/cronGuard',()=>({withCronGuard:(_options:any,handler:any)=>handler}))
jest.mock('@/lib/analytics/funnel',()=>({FUNNEL_EVENTS:{INQUIRY_BROADCASTED:'test'},trackFunnelEvent:jest.fn()}))
jest.mock('@/lib/services/canonicalWriteGateway',()=>({canonicalWriteGateway:{appendNotification:(...args:any[])=>mockAppend(...args)}}))
jest.mock('@/lib/supabase/server',()=>({createAdminClient:()=>({from:(table:string)=>{
 let op='read';let reminder=false;const checks:Record<string,unknown>={}
 const q:any={select:()=>q,eq:(key:string,value:unknown)=>{checks[key]=value;return q},is:()=>q,in:()=>q,limit:()=>q,order:()=>q,lte:()=>{reminder=true;return q},range:()=>q,gte:()=>q,lt:()=>q,not:()=>q,update:()=>{op='write';return q},then:(done:any)=>{
  mockCalls.push(table+':'+op)
  let data:any[]=[];let error:any=null
  if(table==='povprasevanja'&&!reminder)data=op==='write'?[{id:'request'}]:[{id:'request',category_id:'category',title:'Synthetic request'}]
  if(table==='obrtnik_categories')data=[{obrtnik_id:'worker'}]
  if(table==='obrtnik_profiles')data=[{id:'worker'}]
  if(table==='profiles'){
   if(mockProfileError)error={code:'08006'}
   else if((checks.is_suspended===undefined||checks.is_suspended===mockSuspended)&&(checks.role===undefined||checks.role===mockRole))data=[{id:'worker',is_suspended:mockSuspended,role:mockRole}]
  }
  return Promise.resolve({data,error}).then(done)
 }};return q
}})}))
beforeEach(()=>{mockSuspended=true;mockProfileError=false;mockRole='obrtnik';mockAppend.mockClear();mockCalls.length=0;mockAppend.mockResolvedValue({})})
const sweep=()=>GET(new NextRequest('http://localhost/api/cron/notification-sweep'))
it('an available but suspended provider is not notified or used to claim an inquiry',async()=>{
 const response=await sweep();expect(response.status).toBe(200)
 expect(mockAppend).not.toHaveBeenCalled();expect(mockCalls).not.toContain('povprasevanja:write')
})
it('an available nonsuspended provider still receives the lead',async()=>{
 mockSuspended=false;expect((await sweep()).status).toBe(200)
 expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({user_id:'worker'}),'api.cron.notification-sweep')
})
it('profile eligibility query failure is explicit and never authorizes delivery',async()=>{
 mockProfileError=true;expect((await sweep()).status).toBe(503)
 expect(mockAppend).not.toHaveBeenCalled();expect(mockCalls).not.toContain('povprasevanja:write')
})

it('retains existing verified providers with a legacy unset role',async()=>{
 mockSuspended=false;mockRole=null;expect((await sweep()).status).toBe(200)
 expect(mockAppend).toHaveBeenCalledWith(expect.objectContaining({user_id:'worker'}),'api.cron.notification-sweep')
})
