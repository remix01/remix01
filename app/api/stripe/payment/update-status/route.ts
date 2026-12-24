import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getEscrowByPaymentIntent, getEscrowTransaction } from '@/lib/escrow'
import { stripe } from '@/lib/stripe/client'
import { escrowParty } from '@/lib/services/escrowAccess'
import { syncEscrowWithPaymentIntent } from '@/lib/services/escrowSettlement'

/**
 * Called by the browser after the card was confirmed. It only asks for a check:
 * whether the payment is made is read from Stripe, not from the request.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { offerId, paymentIntentId } = await req.json()
    if (!offerId || !paymentIntentId) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const escrow = await getEscrowByPaymentIntent(paymentIntentId)
    if (!escrow || escrow.ponudba_id !== offerId || escrowParty(escrow, user) !== 'customer') {
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    await syncEscrowWithPaymentIntent(await stripe.paymentIntents.retrieve(paymentIntentId), 'browser')
    const status = (await getEscrowTransaction(escrow.id))?.status
    if (status === 'pending' || status === 'cancelled') {
      return NextResponse.json({ error: 'Payment is not completed', status }, { status: 409 })
    }
    return NextResponse.json({ success: true, status })
  } catch (error) {
    console.error('[stripe/payment/update-status]', error)
    return NextResponse.json({ error: 'Failed to update status' }, { status: 500 })
  }
}
