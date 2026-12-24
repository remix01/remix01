import { awardReferralBonus } from '@/lib/referral/referralService'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Job completion webhook - award referral bonuses
 * POST /api/webhooks/job-completed
 * Called by our own backend when a job/task is marked as completed.
 * It grants credit, so it needs the shared secret: Authorization: Bearer CRON_SECRET
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const { partnerId, jobId } = await request.json()
    
    if (!partnerId || !jobId) {
      return NextResponse.json(
        { error: 'Missing partnerId or jobId' },
        { status: 400 }
      )
    }
    
    // Award referral bonus to this user if they have an unrewarded referral
    const success = await awardReferralBonus(partnerId)
    
    if (success) {
      console.log(`[v0] Referral bonus awarded for job ${jobId} completed by ${partnerId}`)
      return NextResponse.json({ success: true, bonusAwarded: true })
    }
    
    return NextResponse.json({ success: true, bonusAwarded: false })
  } catch (error) {
    console.error('[v0] Job completion webhook error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
