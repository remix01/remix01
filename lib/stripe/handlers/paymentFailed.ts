import Stripe from 'stripe'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { enqueue } from '@/lib/jobs/queue'

export async function handlePaymentFailed(event: Stripe.Event) {
  const pi = event.data.object as Stripe.PaymentIntent

  // A declined card does not end the payment: the customer can try another one on
  // the same PaymentIntent. The escrow stays 'pending'; it is cancelled only by
  // payment_intent.canceled.
  console.info('[WEBHOOK] Payment attempt failed', {
    paymentIntentId: pi.id,
    failureCode: pi.last_payment_error?.code,
  })

  // Send payment failure email
  try {
    const userId = pi.metadata?.user_id || pi.metadata?.obrtnik_id
    let recipientEmail: string | null = null
    let recipientName = ''

    if (userId) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('email, full_name')
        .eq('id', userId)
        .maybeSingle()
      recipientEmail = profile?.email ?? null
      recipientName = profile?.full_name ?? ''
    }

    if (recipientEmail) {
      await enqueue('sendEmail', {
        to: recipientEmail,
        template: 'payment_failed',
        customData: {
          recipientName,
          failureReason: pi.last_payment_error?.message ?? 'Plačilo ni bilo uspešno.',
        },
      })
    }
  } catch (err) {
    console.error('[WEBHOOK] payment_intent.payment_failed: email failed', err)
  }
}
