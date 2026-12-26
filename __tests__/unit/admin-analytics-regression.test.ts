const tables:Record<string,any[]>={}
let actor='owner'
const from=jest.fn((table:string)=>{
 let payload:any;let op='read';const filters:Array<(r:any)=>boolean>=[]
 const result=()=>{let rows=(tables[table]??[]).filter(r=>filters.every(f=>f(r)));if(op==='upsert'||op==='update'){Object.assign(rows[0],payload)};return {data:rows,error:null}}
 const q:any={select:()=>q,order:()=>q,range:()=>q,eq:(k:string,v:any)=>(filters.push(r=>r[k]===v),q),upsert:(p:any)=>(payload=p,op='upsert',q),update:(p:any)=>(payload=p,op='update',q),maybeSingle:async()=>({...result(),data:result().data[0]??null}),single:async()=>({...result(),data:result().data[0]}),then:(done:any)=>Promise.resolve(result()).then(done)};return q
})
jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{from:(t:string)=>from(t)}}))
jest.mock('@/lib/admin-auth',()=>({requireAdmin:jest.fn(async()=>({userId:actor})),toAdminAuthFailure:()=>({code:'INTERNAL_ERROR'})}))
import {GET as analytics} from '@/app/api/admin/analytics/route'
beforeEach(()=>{Object.keys(tables).forEach(k=>delete tables[k]);jest.clearAllMocks()})
it('accepted offer alone creates neither revenue nor paid conversion',async()=>{
 tables.ponudbe=[{id:'offer',status:'sprejeta'}];tables.povprasevanja=[{id:'request',status:'v_teku'}]
 const data=await (await analytics({} as any)).json()
 expect(data.kpis.monthlyRevenue).toBe(0);expect(data.marketplaceMetrics.paidTransactions).toBe(0);expect(data.marketplaceMetrics.acceptedOffers).toBe(1)
})
it('confirmed commission is EUR while selected-period AI cost is USD',async()=>{
 const now=new Date().toISOString()
 tables.escrow_transactions=[{id:'escrow',status:'released',partner_id:'worker',amount_total_cents:25000,commission_cents:2500,payout_cents:22500,paid_at:now,released_at:now,stripe_charge_id:'ch_synthetic',stripe_payment_intent_id:'pi_synthetic',stripe_transfer_id:'tr_synthetic'}]
 tables.commission_logs=[{id:'log',escrow_id:'escrow',status:'transferred',partner_id:'worker',gross_amount_cents:25000,partner_payout_cents:22500,commission_cents:2500,transferred_at:now,stripe_transfer_id:'tr_synthetic'}]
 tables.ai_usage_logs=[{id:'usage',cost_usd:1.25,created_at:now,user_id:'worker'}]
 const data=await (await analytics({} as any)).json();expect(data.kpis.monthlyRevenue).toBe(25);expect(data.aiAnalytics.totalAiCost).toBe(1.25);expect(data.currencies).toEqual({commission:'EUR',ai:'USD'})
})

it('UTC month boundary includes Postgres timestamps with explicit offsets',async()=>{
 const now=new Date();const boundary=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)).toISOString().slice(0,19)+'+00:00'
 tables.escrow_transactions=[{id:'escrow',status:'released',partner_id:'worker',amount_total_cents:50500,commission_cents:5050,payout_cents:45450,paid_at:boundary,stripe_charge_id:'ch_synthetic',stripe_payment_intent_id:'pi_synthetic',stripe_transfer_id:'tr_synthetic'}]
 tables.commission_logs=[{id:'log',escrow_id:'escrow',status:'transferred',partner_id:'worker',gross_amount_cents:50500,partner_payout_cents:45450,commission_cents:5050,transferred_at:boundary,stripe_transfer_id:'tr_synthetic'}]
 const data=await (await analytics({} as any)).json();expect(data.kpis.monthlyRevenue).toBe(50.5)
})

it('inconsistent ledger amounts return an error rather than zero revenue',async()=>{
 const now=new Date().toISOString()
 tables.escrow_transactions=[{id:'escrow',status:'released',partner_id:'worker',amount_total_cents:25000,commission_cents:2500,payout_cents:22500,paid_at:now,stripe_charge_id:'ch_synthetic',stripe_payment_intent_id:'pi_synthetic',stripe_transfer_id:'tr_synthetic'}]
 tables.commission_logs=[{id:'log',escrow_id:'escrow',status:'transferred',partner_id:'worker',gross_amount_cents:25000,partner_payout_cents:22000,commission_cents:3000,transferred_at:now,stripe_transfer_id:'tr_synthetic'}]
 const res=await analytics({} as any);expect(res.status).toBe(500);expect((await res.json()).ok).toBe(false)
})
