import { stripe } from '@/lib/stripe/client'
import { isPayoutReady } from '@/lib/stripe/connect'
import { supabaseAdmin } from '@/lib/supabase-admin'

export async function syncConnectedAccountStatus(connectedAccountId: string) {
  const { data: canonicalPartner, error: lookupError } = await supabaseAdmin
    .from('obrtnik_profiles')
    .select('id, stripe_account_id')
    .eq('stripe_account_id', connectedAccountId)
    .maybeSingle()

  // Errors are thrown so that Stripe delivers the event again
  if (lookupError) throw new Error(`[WEBHOOK] Connect account lookup failed: ${lookupError.message}`)

  if (!canonicalPartner) {
    console.log(`[WEBHOOK] Connect account ${connectedAccountId} not found in obrtnik_profiles`)
    return
  }

  // The current state, because events can arrive late or in another order
  const account = await stripe.accounts.retrieve(connectedAccountId)

  const { error: updateError } = await supabaseAdmin
    .from('obrtnik_profiles')
    .update({ stripe_onboarding_complete: isPayoutReady(account) })
    .eq('id', canonicalPartner.id)
  if (updateError) throw new Error(`[WEBHOOK] Connect account update failed: ${updateError.message}`)

  console.log(`[WEBHOOK] Connect account ${connectedAccountId} synced`)
}
