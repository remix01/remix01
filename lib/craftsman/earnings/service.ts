import type { SupabaseClient } from '@supabase/supabase-js'
import type { EarningsPayoutDto, EarningsResponseDto } from './types'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { stripe } from '@/lib/stripe/client'
import { stripeTestMode } from '@/lib/stripe/testMode'
import type { Database } from '@/types/supabase'

type Tables = Database['public']['Tables']
type Escrow = Tables['escrow_transactions']['Row']
type Commission = Tables['commission_logs']['Row']

export class EarningsServiceError extends Error {
  constructor(public code: string, message: string, public status: number) {
    super(message)
    this.name = 'EarningsServiceError'
  }
}

function inconsistent(): never {
  throw new EarningsServiceError('INCONSISTENT_LEDGER', 'Plačila in prenosi se ne ujemajo. Potreben je pregled.', 409)
}

// PostgREST can cap the page size independently of the ten rows shown in the UI.
async function ledger<T extends { id: string }>(table: 'escrow_transactions' | 'commission_logs', columns: string, partner: string) {
  const rows = new Map<string, T>()
  let total: number | undefined
  do {
    const { data, count, error } = await supabaseAdmin.from(table)
      .select(columns, { count: 'exact' }).eq('partner_id', partner)
      .order('id').range(rows.size, rows.size + 499)
    if (error || !data || count == null) throw new EarningsServiceError('LEDGER_READ', 'Branje plačil ni uspelo.', 503)
    if (total !== undefined && count !== total) inconsistent()
    total = count
    if (!data.length && total > rows.size) inconsistent()
    for (const row of data as unknown as T[]) {
      if (rows.has(row.id)) inconsistent()
      rows.set(row.id, row)
    }
  } while (rows.size < total)
  return Array.from(rows.values())
}

const month = new Intl.DateTimeFormat('sl-SI', { year: 'numeric', month: '2-digit', timeZone: 'Europe/Ljubljana' })

function summarize(rows: Escrow[], commissions: Commission[]) {
  const logs = new Map<string, Commission>()
  for (const log of commissions) {
    if (log.status !== 'transferred') continue
    if (!log.escrow_id || logs.has(log.escrow_id)) inconsistent()
    logs.set(log.escrow_id, log)
  }
  const payoutList: EarningsPayoutDto[] = []
  const currentMonth = month.format(new Date())
  let total = 0, monthly = 0, paidOrdersCount = 0, pending = 0
  let authorized = 0, captured = 0, held = 0, commission = 0, refunded = 0, disputed = 0
  for (const row of rows) {
    const { status, amount_total_cents: gross, commission_cents: fee, payout_cents: net } = row
    if (status === 'pending' || status === 'cancelled') continue
    if (!row.stripe_payment_intent_id?.startsWith('pi_') ||
        ![gross, fee, net].every(n => Number.isSafeInteger(n) && n >= 0) || gross <= 0 || net + fee !== gross) inconsistent()
    const collected = row.stripe_capture_status === 'captured' && row.stripe_charge_id?.startsWith('ch_')
    if (status === 'refunded') {
      // Cancelling an uncaptured authorisation has no monetary refund.
      if (row.stripe_refund_id?.startsWith('re_')) refunded += gross
      else if (collected || row.stripe_refund_id) inconsistent()
      continue
    }
    if (status === 'disputed' || status === 'resolving') {
      disputed += gross
      continue
    }
    if (!['paid', 'releasing', 'released'].includes(status) || row.stripe_refund_id) inconsistent()
    if (!collected) {
      if (!row.paid_at || row.stripe_capture_status != null || status === 'released' || row.stripe_transfer_id) inconsistent()
      authorized += gross
      continue
    }
    captured += gross
    paidOrdersCount++
    if (status !== 'released') {
      if (row.stripe_transfer_id) inconsistent()
      held += gross
      if (status === 'paid' && row.stripe_release_status === 'release') pending += net
      continue
    }
    const log = logs.get(row.id)
    const date = row.stripe_release_completed_at ?? row.released_at
    if (!log || !date || !Number.isFinite(Date.parse(date)) ||
        !row.stripe_transfer_id?.startsWith('tr_') || log.stripe_transfer_id !== row.stripe_transfer_id ||
        log.gross_amount_cents !== gross || log.commission_cents !== fee || log.partner_payout_cents !== net) inconsistent()
    logs.delete(row.id)
    total += net
    commission += fee
    if (month.format(new Date(date)) === currentMonth) monthly += net
    payoutList.push({ id: row.id, created_at: date, amount: net / 100, amount_eur: net / 100, ponudba_id: row.ponudba_id })
  }
  if (logs.size) inconsistent()
  payoutList.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  return {
    statistics: {
      thisMonthEarnings: monthly / 100, totalEarnings: total / 100, paidOrdersCount, pendingPayouts: pending / 100,
      authorized: authorized / 100, captured: captured / 100, held: held / 100,
      commission: commission / 100, refunded: refunded / 100, disputed: disputed / 100,
    },
    recentPayouts: payoutList.slice(0, 10),
  }
}

export const earningsService = {
  async getCraftsmanEarnings(_supabase: SupabaseClient, userId: string): Promise<EarningsResponseDto> {
    const { data: partner, error } = await supabaseAdmin.from('obrtnik_profiles')
      .select('id, stripe_account_id, subscription_tier').eq('id', userId).maybeSingle()
    if (error) throw new EarningsServiceError('PROFILE_READ', 'Preverjanje računa ni uspelo.', 503)
    if (!partner) throw new EarningsServiceError('PARTNER_NOT_FOUND', 'Partner not found', 404)
    const [rows, logs, account] = await Promise.all([
      ledger<Escrow>('escrow_transactions', 'id,ponudba_id,status,amount_total_cents,commission_cents,payout_cents,paid_at,released_at,stripe_payment_intent_id,stripe_charge_id,stripe_capture_status,stripe_transfer_id,stripe_release_status,stripe_release_completed_at,stripe_refund_id', userId),
      ledger<Commission>('commission_logs', 'id,escrow_id,status,stripe_transfer_id,gross_amount_cents,commission_cents,partner_payout_cents', userId),
      partner.stripe_account_id ? stripe.accounts.retrieve(partner.stripe_account_id) : null,
    ])
    if (account && (account.id !== partner.stripe_account_id || (account.metadata?.userId && account.metadata.userId !== userId))) inconsistent()
    return {
      stripeAccountId: partner.stripe_account_id,
      stripeOnboardingComplete: !!account && account.id === partner.stripe_account_id &&
        account.capabilities?.transfers === 'active' && account.details_submitted === true && account.payouts_enabled === true,
      onboardingEnabled: stripeTestMode(),
      subscriptionPlan: partner.subscription_tier || 'start',
      ...summarize(rows, logs),
    }
  },
}
