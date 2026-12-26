import { supabaseAdmin } from '@/lib/supabase-admin'
import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin, toAdminAuthFailure } from '@/lib/admin-auth'

export const dynamic = 'force-dynamic'

async function ledger(table:string,columns:string) {
 const rows:any[]=[]
 for(let offset=0;;offset+=500) {
  const {data,error}=await (supabaseAdmin as any).from(table).select(columns).order('id').range(offset,offset+499)
  if(error) throw error
  rows.push(...data)
  if(data.length<500)return rows
 }
}

async function getAnalyticsData() {
 const now=new Date()
 const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)).toISOString()
 const previous=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1)).toISOString()
 const [commissions,escrows,requests,offers,users,usage]=await Promise.all([
  ledger('commission_logs','id,escrow_id,partner_id,gross_amount_cents,commission_cents,partner_payout_cents,stripe_transfer_id,status,transferred_at'),
  ledger('escrow_transactions','id,partner_id,status,amount_total_cents,commission_cents,payout_cents,paid_at,released_at,stripe_charge_id,stripe_payment_intent_id,stripe_transfer_id'),
  ledger('povprasevanja','id,status,created_at,obrtnik_id'),ledger('ponudbe','id,status,created_at'),
  ledger('profiles','id,email,role,subscription_tier'),ledger('ai_usage_logs','id,user_id,cost_usd,created_at'),
 ])
 const byEscrow=new Map(escrows.map(e=>[e.id,e]))
 const seen=new Set<string>()
 const verified=commissions.filter(c=>c.status==='transferred').map(c=>{
  const e=byEscrow.get(c.escrow_id)
  if(seen.has(c.escrow_id))throw new Error('Duplicate escrow commission')
  seen.add(c.escrow_id)
  if(!e||!e.paid_at||!e.stripe_charge_id||!e.stripe_payment_intent_id||c.commission_cents<0||e.status!=='released'||!c.stripe_transfer_id||c.stripe_transfer_id!==e.stripe_transfer_id||!Number.isSafeInteger(c.commission_cents)||!c.transferred_at)throw new Error('Ledger references inconsistent')
  if([c.gross_amount_cents,c.commission_cents,c.partner_payout_cents,e.amount_total_cents,e.commission_cents,e.payout_cents].some(v=>!Number.isSafeInteger(v)||v<0)||c.gross_amount_cents!==e.amount_total_cents||c.commission_cents!==e.commission_cents||c.partner_payout_cents!==e.payout_cents||c.gross_amount_cents!==c.commission_cents+c.partner_payout_cents||c.partner_id!==e.partner_id)throw new Error('Ledger amount mismatch')
  return c
 })
 const current=verified.filter(c=>Date.parse(c.transferred_at)>=Date.parse(start)&&Date.parse(c.transferred_at)<=now.getTime())
 const before=verified.filter(c=>Date.parse(c.transferred_at)>=Date.parse(previous)&&Date.parse(c.transferred_at)<Date.parse(start))
 const sum=(rows:any[])=>rows.reduce((n,c)=>n+c.commission_cents,0)/100
 const monthlyRevenue=sum(current),prev=sum(before)
 const revenueByDate:Record<string,number>={}
 for(const c of current){const day=new Date(c.transferred_at).toISOString().slice(0,10);revenueByDate[day]=(revenueByDate[day]??0)+c.commission_cents/100}
 const monthlyUsage=usage.filter(u=>Date.parse(u.created_at)>=Date.parse(start)&&Date.parse(u.created_at)<=now.getTime())
 if(monthlyUsage.some(u=>typeof u.cost_usd!=='number'||!Number.isFinite(u.cost_usd)))throw new Error('Invalid AI cost')
 const totalAiCost=monthlyUsage.reduce((n,u)=>n+u.cost_usd,0)
 const tiers=new Map(users.map(u=>[u.id,u.subscription_tier]))
 const proCost=monthlyUsage.filter(u=>tiers.get(u.user_id)==='pro').reduce((n,u)=>n+u.cost_usd,0)
 const accepted=offers.filter(o=>['sprejeta','accepted'].includes(o.status)).length
 const paid=escrows.filter(e=>e.paid_at&&e.stripe_charge_id&&e.stripe_payment_intent_id&&['paid','released','refunded','disputed'].includes(e.status)).length
 const completedJobs=requests.filter(r=>['zakljuceno','ocenjeno'].includes(r.status)).length
 return {ok:true,period:{from:start,to:now.toISOString(),timeZone:'UTC'},currencies:{commission:'EUR',ai:'USD'},
 kpis:{monthlyRevenue,completedJobs,conversionRate:requests.length?paid/requests.length*100:0,activeProUsers:users.filter(u=>u.subscription_tier==='pro').length,monthlyRevenueChange:prev?(monthlyRevenue-prev)/prev*100:undefined},
 revenueChart:Object.entries(revenueByDate).sort().map(([date,revenue])=>({date,revenue})),
 aiAnalytics:{totalAiCost,avgMessagesPerUser:new Set(monthlyUsage.map(u=>u.user_id)).size?monthlyUsage.length/new Set(monthlyUsage.map(u=>u.user_id)).size:0,proUsagePercentage:totalAiCost?proCost/totalAiCost*100:0,freeUsagePercentage:totalAiCost?(totalAiCost-proCost)/totalAiCost*100:0},
 marketplaceMetrics:{totalRequests:requests.length,totalOffers:offers.length,acceptedOffers:accepted,paidTransactions:paid,payouts:verified.length,completedJobs,avgOffersPerRequest:requests.length?offers.length/requests.length:0,acceptanceRate:offers.length?accepted/offers.length*100:0},
 topUsers:users.filter(u=>u.role==='obrtnik').map(u=>({...u,jobs_completed:requests.filter(r=>r.obrtnik_id===u.id&&['zakljuceno','ocenjeno'].includes(r.status)).length,revenue_generated:sum(current.filter(c=>c.partner_id===u.id))})).sort((a,b)=>b.revenue_generated-a.revenue_generated).slice(0,10)}
}

export async function GET(_request: NextRequest) {
  try {
    await requireAdmin()
    const data = await getAnalyticsData()

    return NextResponse.json(data)
  } catch (error) {
    console.error('[v0] GET /api/admin/analytics error:', error)
    const authFailure = toAdminAuthFailure(error)
    if (authFailure.code === 'UNAUTHORIZED' || authFailure.code === 'FORBIDDEN') {
      return NextResponse.json(
        {
          ok: false,
          error: authFailure.message,
          canonical_error: {
            code: authFailure.code,
            message: authFailure.message,
          },
        },
        { status: authFailure.status }
      )
    }

    return NextResponse.json(
      {
        ok: false,
        error: 'Napaka pri pridobivanju analitike',
        canonical_error: {
          code: 'INTERNAL_ERROR',
          message: 'Napaka pri pridobivanju analitike',
        },
      },
      { status: 500 }
    )
  }
}
