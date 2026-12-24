/**
 * Commission Service — reports on platform commissions.
 *
 * The rows are written by escrowSettlement.ts when a craftsman is actually paid.
 * This service must not transfer money itself: a second way to pay the same job
 * would be a second payment.
 */

import { supabaseAdmin } from '@/lib/supabase-admin'
import { releaseEscrow } from '@/lib/services/escrowSettlement'

export const commissionService = {
  /**
   * Payouts that could not be made at the release because the craftsman had no
   * active Stripe account: the money is captured, the escrow still 'paid'.
   */
  async retryFailedTransfers() {
    const { data: waiting, error } = await supabaseAdmin
      .from('escrow_transactions')
      .select('id')
      .eq('status', 'paid')
      .eq('stripe_release_status', 'release')
      .order('updated_at', { ascending: true })
      .limit(20)
    if (error) throw new Error(`[CommissionService] ${error.message}`)

    let succeeded = 0
    let failed = 0
    for (const { id } of waiting ?? []) {
      try {
        const result = await releaseEscrow(id, 'paid', { actor: 'system', actorId: 'payout-retry', reason: 'payout_retry' })
        if (result.status === 'released') succeeded++
      } catch (err) {
        failed++
        console.error(`[CommissionService] Payout retry of escrow ${id} failed:`, err)
      }
    }
    return { retried: waiting?.length ?? 0, succeeded, failed }
  },

  /**
   * Refund a commission if job is disputed/refunded
   */
  async refundCommission(commissionId: string) {
    const { data: commission, error: fetchError } = await supabaseAdmin
      .from('commission_logs')
      .select('*')
      .eq('id', commissionId)
      .single()

    if (fetchError || !commission) {
      throw new Error(`Commission log not found: ${commissionId}`)
    }

    // 'refunded' would hide that the craftsman still has the money
    if (commission.status === 'transferred') {
      throw new Error(`Commission ${commissionId} is paid out: reverse Stripe transfer ${commission.stripe_transfer_id} first`)
    }

    const { error } = await supabaseAdmin
      .from('commission_logs')
      .update({
        status: 'refunded',
        refunded_at: new Date().toISOString(),
        notes: 'Commission refunded due to job dispute/refund',
      })
      .eq('id', commissionId)

    if (error) {
      throw error
    }
  },

  /**
   * Get partner's commission summary
   */
  async getPartnerCommissions(partnerId: string, months?: number) {
    const fromDate = months
      ? new Date(Date.now() - months * 30 * 24 * 60 * 60 * 1000).toISOString()
      : new Date('2020-01-01').toISOString()

    const { data, error } = await supabaseAdmin
      .from('commission_logs')
      .select(
        `
        id,
        gross_amount_cents,
        commission_cents,
        partner_payout_cents,
        status,
        created_at,
        transferred_at
        `
      )
      .eq('partner_id', partnerId)
      .gte('created_at', fromDate)
      .order('created_at', { ascending: false })

    if (error) {
      throw error
    }

    // Calculate summary stats
    const summary = {
      total_jobs: data?.length || 0,
      total_gross_eur: (data?.reduce((sum: any, log: any) => sum + log.gross_amount_cents, 0) || 0) / 100,
      total_commission_eur: (data?.reduce((sum: any, log: any) => sum + log.commission_cents, 0) || 0) / 100,
      total_payout_eur: (data?.reduce((sum: any, log: any) => sum + log.partner_payout_cents, 0) || 0) / 100,
      transferred_count: (data?.filter((log: any) => log.status === 'transferred').length || 0),
      pending_count: (data?.filter((log: any) => log.status === 'earned').length || 0),
      failed_count: (data?.filter((log: any) => log.status === 'failed').length || 0),
      logs: data || [],
    }

    return summary
  },

  /**
   * Get platform revenue summary
   */
  async getPlatformRevenue(months?: number) {
    const fromDate = months
      ? new Date(Date.now() - months * 30 * 24 * 60 * 60 * 1000).toISOString()
      : new Date('2020-01-01').toISOString()

    const { data, error } = await supabaseAdmin
      .from('commission_logs')
      .select('commission_cents, status, created_at')
      .gte('created_at', fromDate)

    if (error) {
      throw error
    }

    const revenue = {
      total_commission_eur: (data?.reduce((sum: any, log: any) => sum + log.commission_cents, 0) || 0) / 100,
      earned_commission_eur: (data
        ?.filter((log: any) => ['earned', 'transferred', 'refunded'].includes(log.status))
        .reduce((sum: any, log: any) => sum + log.commission_cents, 0) || 0) / 100,
      transferred_commission_eur: (data
        ?.filter((log: any) => log.status === 'transferred')
        .reduce((sum: any, log: any) => sum + log.commission_cents, 0) || 0) / 100,
      pending_commission_eur: (data
        ?.filter((log: any) => log.status === 'pending')
        .reduce((sum: any, log: any) => sum + log.commission_cents, 0) || 0) / 100,
      jobs_completed: data?.length || 0,
    }

    return revenue
  },
}
