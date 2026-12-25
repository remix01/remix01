import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { paymentService } from '@/lib/services/paymentService'
import { handleServiceError } from '@/lib/services/serviceError'

/**
 * Same payment as POST /api/payments/create-intent. Body: { offerId }
 * amount and craftsmanId are ignored: both are defined by the accepted offer.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { offerId } = await req.json()
    if (!offerId) return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })

    const payment = await paymentService.createPaymentIntent(user.id, offerId, user.email ?? '')
    return NextResponse.json({ clientSecret: payment.clientSecret, paymentIntentId: payment.paymentIntentId })
  } catch (error) {
    console.error('[stripe/payment/create-intent]', error)
    return handleServiceError(error)
  }
}
