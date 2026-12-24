/**
 * Commission Subscriber — keeps the commission report in line with refunds.
 *
 * The commission row and the payout itself are made in escrowSettlement.ts, at
 * the moment of the release. Nothing here may pay the craftsman: this runs on an
 * event that can be delivered more than once.
 */

import { eventBus } from '../eventBus'
import { idempotency } from '../idempotency'
import { commissionService } from '@/lib/services/commissionService'
import { supabaseAdmin } from '@/lib/supabase-admin'

export function registerCommissionSubscriber() {
  /**
   * When escrow is refunded, mark commission as refunded
   */
  eventBus.on('escrow.refunded', async (payload) => {
    try {
      const skip = await idempotency.checkAndMark(
        'escrow.refunded',
        'commission',
        payload.transactionId
      )
      if (skip) return

      console.log(`[CommissionSubscriber] Processing escrow.refunded for ${payload.transactionId}`)

      // Find commission log for this escrow
      const { data: commission, error } = await supabaseAdmin
        .from('commission_logs')
        .select('id')
        .eq('escrow_id', payload.transactionId)
        .single()

      if (error || !commission) {
        console.warn(
          `[CommissionSubscriber] Commission log not found for escrow ${payload.transactionId}`
        )
        return
      }

      // Mark as refunded
      await commissionService.refundCommission(commission.id)
      console.log(`[CommissionSubscriber] Commission refunded: ${commission.id}`)

    } catch (err) {
      await idempotency.release('escrow.refunded', 'commission', payload.transactionId).catch(() => {})
      console.error('[CommissionSubscriber] Error processing escrow.refunded:', err)
    }
  })
}
