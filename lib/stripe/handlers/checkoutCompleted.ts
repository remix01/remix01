import Stripe from 'stripe'
import { stripe as stripeProxy } from '@/lib/stripe'
import { subscriptionService } from '@/lib/services/subscription.service'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { enqueue } from '@/lib/jobs/queue'

/**
 * A craftsman who pays before confirming their email has no session at checkout,
 * so Stripe gets no user ID. Match by email, and never take over a profile that
 * already belongs to a Stripe customer.
 */
async function findProfileIdByEmail(session: Stripe.Checkout.Session): Promise<string | null> {
  const email = (session.customer_email ?? session.customer_details?.email)?.trim().toLowerCase()
  if (!email) return null

  const { data } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('email', email)
    .is('stripe_customer_id', null)
    .maybeSingle()

  return data?.id ?? null
}

export async function handleCheckoutCompleted(event: Stripe.Event) {
  const session = event.data.object as Stripe.Checkout.Session
  if (session.mode !== 'subscription') return

  const userId = session.client_reference_id ?? (await findProfileIdByEmail(session))
  const customerId = session.customer as string
  const subscriptionId = session.subscription as string
  if (!customerId) return

  let tier: 'start' | 'pro' | 'elite' = 'start'
  if (subscriptionId) {
    const subscription = await stripeProxy.subscriptions.retrieve(subscriptionId)
    const priceId = subscription.items.data[0]?.price.id ?? ''
    tier = subscriptionService.tierFromPriceId(priceId)
  }

  await subscriptionService.updateSubscription(userId, customerId, tier, subscriptionId)

  // Send subscription confirmation email
  try {
    let recipientEmail: string | null = session.customer_email ?? null
    let recipientName = ''

    if (!recipientEmail && userId) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('email, full_name')
        .eq('id', userId)
        .maybeSingle()
      recipientEmail = profile?.email ?? null
      recipientName = profile?.full_name ?? ''
    }

    if (recipientEmail) {
      const tierLabel = tier === 'pro' ? 'PRO' : tier === 'elite' ? 'ELITE' : 'START'
      await enqueue('sendEmail', {
        to: recipientEmail,
        template: 'subscription_activated',
        customData: { recipientName, tier, tierLabel, subscriptionId },
      })
    }
  } catch (err) {
    console.error('[WEBHOOK] checkout.session.completed: subscription email failed', err)
  }
}
