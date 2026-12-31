import { NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { checkRateLimit } from '@/lib/rateLimit'
import { apiError, apiSuccess, badRequest, internalError, notFound, tooManyRequests, unauthorized } from '@/lib/api-response'
import { refuseForeignKey } from '@/lib/idempotency/checkoutKey'
import { paymentService } from '@/lib/services/paymentService'
import { ServiceError } from '@/lib/services/serviceError'

/**
 * Payment for the accepted offer of an inquiry.
 * Body: { inquiryId, partnerId, amountCents? } or { ponudbaId, amountCents? }
 *
 * The amount is taken from the offer. amountCents is only compared with it, so
 * that the customer never pays a different price from the one they saw.
 */
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return unauthorized()

    const { allowed, retryAfter } = await checkRateLimit(`escrow_create:${user.id}`, 5, 60_000)
    if (!allowed) return tooManyRequests(`Too many requests. Try again in ${retryAfter}s.`)

    const { ponudbaId, inquiryId, partnerId, amountCents } = await request.json()
    if (!ponudbaId && (!inquiryId || !partnerId)) {
      return badRequest('ponudbaId or inquiryId and partnerId are required')
    }

    const refused = await refuseForeignKey(request, user.id, { ponudbaId, inquiryId, partnerId, amountCents })
    if (refused) return refused

    let query = supabaseAdmin.from('ponudbe').select('id, price_estimate').eq('status', 'sprejeta')
    query = ponudbaId
      ? query.eq('id', ponudbaId)
      : query.eq('povprasevanje_id', inquiryId).eq('obrtnik_id', partnerId)
    const { data: ponudba, error } = await query.limit(1).maybeSingle()
    if (error) throw new Error(error.message)
    if (!ponudba) return notFound('Accepted offer not found')

    if (amountCents !== undefined && amountCents !== Math.round((ponudba.price_estimate ?? 0) * 100)) {
      return badRequest('amountCents: does not match the accepted offer')
    }

    const payment = await paymentService.createPaymentIntent(user.id, ponudba.id, user.email ?? '')
    return apiSuccess({
      escrowId: payment.escrowId,
      clientSecret: payment.clientSecret,
      amountCents: payment.amount,
      commissionCents: payment.commissionCents,
      payoutCents: payment.payoutCents,
    })
  } catch (err) {
    if (err instanceof ServiceError) return apiError(err.message, err.statusCode)
    console.error('[ESCROW CREATE]', err)
    return internalError('Stripe error. Please try again.')
  }
}
