import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { paymentService, handleServiceError } from '@/lib/services'
import { paymentLimiter } from '@/lib/rate-limit/limiters'
import { refuseForeignKey } from '@/lib/idempotency/checkoutKey'

/**
 * Opens the payment of an accepted offer. Body: { ponudbaId, amountCents? }
 * amountCents is what the customer saw; it is only compared with the offer.
 */
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized - not logged in' },
        { status: 401 }
      )
    }

    const limit = await paymentLimiter.check(`user:${user.id}`)
    if (!limit.allowed) {
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))
      return NextResponse.json(
        { error: 'Preveč zahtev. Prosimo počakajte.', code: 'RATE_LIMITED', retryAfter },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      )
    }

    const { ponudbaId, amountCents } = (await request.json().catch(() => null)) ?? {}

    if (typeof ponudbaId !== 'string' || !ponudbaId) {
      return NextResponse.json(
        { error: 'ponudbaId is required' },
        { status: 400 }
      )
    }

    const refused = await refuseForeignKey(request, user.id, { ponudbaId, amountCents })
    if (refused) return refused

    // Delegate to service layer
    const result = await paymentService.createPaymentIntent(
      user.id,
      ponudbaId,
      user.email || '',
      amountCents
    )

    return NextResponse.json({
      clientSecret: result.clientSecret,
      amount: result.amount,
      currency: result.currency,
    })
  } catch (error) {
    return handleServiceError(error)
  }
}
