import type { SupabaseClient } from '@supabase/supabase-js'
import type { EarningsBankPayoutDto, EarningsPayoutDto, EarningsResponseDto } from './types'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { stripe } from '@/lib/stripe/client'
import { isHeld, isReceived, REFUND_FAILED, TRANSFER_REVERSED } from '@/lib/payments/stage'

interface PartnerRow {
  id: string
  stripe_account_id: string | null
  stripe_onboarding_complete: boolean | null
  subscription_tier: string | null
}

interface EscrowRow {
  id: string
  created_at: string
  released_at: string | null
  ponudba_id: string | null
  payout_cents: number
  status: string
  stripe_capture_status: string | null
  stripe_release_status: string | null
}

export class EarningsServiceError extends Error {
  code: string
  status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'EarningsServiceError'
    this.code = code
    this.status = status
  }
}

function toPayoutDto(row: EscrowRow): EarningsPayoutDto {
  const amount = row.payout_cents / 100
  return {
    id: row.id,
    created_at: row.released_at ?? row.created_at,
    amount,
    amount_eur: amount,
    ponudba_id: row.ponudba_id ?? null,
  }
}

/** What Stripe sent to the craftsman's bank. Null when Stripe cannot be asked. */
async function getBankPayouts(accountId: string | null): Promise<EarningsBankPayoutDto[] | null> {
  if (!accountId) return []
  try {
    const { data } = await stripe.payouts.list({ limit: 10 }, { stripeAccount: accountId, timeout: 5000, maxNetworkRetries: 0 })
    return data.map((p) => ({
      id: p.id,
      amount: p.amount / 100,
      status: p.status,
      arrival_date: new Date(p.arrival_date * 1000).toISOString(),
    }))
  } catch (err) {
    console.error('[earnings] bank payouts not read:', err instanceof Error ? err.message : err)
    return null
  }
}

export const earningsService = {
  async getCraftsmanEarnings(supabase: SupabaseClient, userId: string): Promise<EarningsResponseDto> {
    // Payout columns are not readable with a user session; userId is the caller
    const { data: partner, error: partnerError } = await supabaseAdmin
      .from('obrtnik_profiles')
      .select('id, stripe_account_id, stripe_onboarding_complete, subscription_tier')
      .eq('id', userId)
      .maybeSingle<PartnerRow>()

    if (partnerError || !partner) {
      throw new EarningsServiceError('PARTNER_NOT_FOUND', 'Partner not found', 404)
    }

    // An accepted offer is not a payment: only the escrow knows about money
    const { data: escrows, error: payoutsError } = await supabase
      .from('escrow_transactions')
      .select('id, created_at, released_at, ponudba_id, payout_cents, status, stripe_capture_status, stripe_release_status')
      .eq('partner_id', partner.id)
      .order('created_at', { ascending: false })
      .returns<EscrowRow[]>()

    if (payoutsError) {
      throw new EarningsServiceError('PAYOUTS_FETCH_FAILED', 'Failed to fetch payouts', 500)
    }

    // Money of a refund that failed is still held, but it belongs to the customer. A reversed transfer was taken back.
    const rows = (escrows ?? []).filter((e) => ![REFUND_FAILED, TRANSFER_REVERSED].includes(e.stripe_release_status ?? ''))
    const payoutList = rows
      .filter((e) => e.status === 'released')
      .map(toPayoutDto)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))

    const totalEarnings = payoutList.reduce((sum, p) => sum + p.amount, 0)

    const now = new Date()
    const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1)
    const thisMonthEarnings = payoutList
      .filter((p) => new Date(p.created_at) >= firstDayOfMonth)
      .reduce((sum, p) => sum + p.amount, 0)

    // Collected from the customer, not yet on the craftsman's Stripe account
    const pendingPayouts = rows
      .filter(isHeld)
      .reduce((sum, e) => sum + e.payout_cents / 100, 0)

    return {
      stripeAccountId: partner.stripe_account_id,
      stripeOnboardingComplete: partner.stripe_onboarding_complete ?? false,
      subscriptionPlan: partner.subscription_tier || 'start',
      statistics: {
        thisMonthEarnings,
        totalEarnings,
        paidOrdersCount: rows.filter(isReceived).length,
        pendingPayouts,
      },
      recentPayouts: payoutList.slice(0, 10),
      bankPayouts: await getBankPayouts(partner.stripe_account_id),
    }
  },
}
