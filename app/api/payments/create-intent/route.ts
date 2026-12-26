import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { paymentService } from '@/lib/services/paymentService'
import { handleServiceError, ServiceError } from '@/lib/services/serviceError'
import { withRateLimit } from '@/lib/rate-limit/with-rate-limit'
import { paymentLimiter } from '@/lib/rate-limit/limiters'
import { withIdempotency } from '@/lib/idempotency/withIdempotency'

async function postHandler(request: NextRequest) {
  try {
    const { ponudbaId } = await request.json()

    if (typeof ponudbaId !== 'string' || !ponudbaId) {
      return NextResponse.json(
        { error: 'ponudbaId is required' },
        { status: 400 }
      )
    }

    // Auth check
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized - not logged in' },
        { status: 401 }
      )
    }

    // Delegate to service layer
    const result = await paymentService.createPaymentIntent(
      user.id,
      ponudbaId,
      user.email || ''
    )

    return NextResponse.json({
      clientSecret: result.clientSecret,
      amount: result.amount,
      currency: result.currency,
      commissionCents: result.commissionCents,
      payoutCents: result.payoutCents,
    })
  } catch (error) {
    if (error instanceof ServiceError) return handleServiceError(error)
    console.error('[api/payments/create-intent] failed', error instanceof Error ? error.name : 'unknown')
    return NextResponse.json({ error: 'Plačila ni bilo mogoče pripraviti.' }, { status: 503 })
  }
}

export const POST = withIdempotency(withRateLimit(paymentLimiter, postHandler), { lockOnly: true })


