import { NextResponse } from 'next/server'
import { stripe } from '@/lib/stripe'
import { isConnectOnboardingEnabled, ONBOARDING_DISABLED } from '@/lib/stripe/connect'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CANONICAL_TABLES, CANONICAL_PROVIDER_RELATIONSHIP } from '@/lib/db/schema-contract'
import { assertCanAccessProviderDashboard, OnboardingGuardError } from '@/lib/onboarding/guards'

export async function POST() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    if (!isConnectOnboardingEnabled()) return NextResponse.json(ONBOARDING_DISABLED, { status: 503 })

    // The same rule as for the link, so that no account is left without one
    try {
      await assertCanAccessProviderDashboard(user.id, { allowStates: ['payout_incomplete'] })
    } catch (error) {
      if (error instanceof OnboardingGuardError) {
        return NextResponse.json({ error: error.message, state: error.state, redirectTo: error.redirectTo }, { status: 403 })
      }
      throw error
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from(CANONICAL_TABLES.user)
      .select('id, role')
      .eq('id', user.id)
      .single()

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'Provider profile not found' },
        { status: 404 }
      )
    }

    if (profile.role !== 'obrtnik') {
      return NextResponse.json(
        { error: 'Only providers can create Stripe Connect accounts' },
        { status: 403 }
      )
    }

    const { data: providerProfile, error: providerError } = await supabaseAdmin
      .from(CANONICAL_TABLES.provider)
      .select('id, stripe_account_id')
      .eq(CANONICAL_PROVIDER_RELATIONSHIP.key, user.id)
      .single()
    if (providerError || !providerProfile) {
      return NextResponse.json(
        { error: 'Provider profile not found' },
        { status: 404 }
      )
    }

    // Check if already has Stripe account
    if (providerProfile.stripe_account_id) {
      return NextResponse.json({
        accountId: providerProfile.stripe_account_id,
        alreadyExists: true
      })
    }

    // Create Stripe Express account
    const account = await stripe.accounts.create({
      type: 'express',
      country: 'SI',
      email: user.email,
      capabilities: {
        transfers: { requested: true },
      },
      // No business_type: the craftsman chooses it at Stripe, a d.o.o. is not an individual
      metadata: {
        userId: user.id,
        platform: 'LiftGO'
      }
    }, {
      // Two clicks give one account. The second gets a 409 while Stripe works on the first,
      // which takes longer than the default two retries.
      idempotencyKey: `connect-account-${user.id}`,
      maxNetworkRetries: 5,
    })

    // Never replaces an account that another request has saved meanwhile
    const { data: saved, error: updateError } = await supabaseAdmin
      .from(CANONICAL_TABLES.provider)
      .update({
        stripe_account_id: account.id,
        stripe_onboarding_complete: false
      })
      .eq(CANONICAL_PROVIDER_RELATIONSHIP.key, user.id)
      .is('stripe_account_id', null)
      .select('id')

    if (updateError) throw new Error(updateError.message)

    if (!saved?.length) {
      const { data: current, error: currentError } = await supabaseAdmin
        .from(CANONICAL_TABLES.provider)
        .select('stripe_account_id')
        .eq(CANONICAL_PROVIDER_RELATIONSHIP.key, user.id)
        .single()
      if (currentError || !current?.stripe_account_id) throw new Error('Stripe account was not saved')
      return NextResponse.json({ accountId: current.stripe_account_id, alreadyExists: true })
    }

    return NextResponse.json({
      accountId: account.id,
      alreadyExists: false
    })

  } catch (error) {
    console.error('[create-account] Error:', error)
    
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
