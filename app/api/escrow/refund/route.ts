import { NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { getEscrowTransaction } from '@/lib/escrow'
import { apiError, apiSuccess, badRequest, forbidden, internalError } from '@/lib/api-response'
import { enqueue } from '@/lib/jobs/queue'
import { withIdempotency } from '@/lib/idempotency/withIdempotency'
import { ESCROW_ADMIN_ROLES } from '@/lib/services/escrowAccess'
import { EscrowError, refundEscrow } from '@/lib/services/escrowSettlement'

/** Return the whole amount to the customer. Finance admins only. */
async function handler(request: NextRequest) {
  let admin
  try {
    admin = await requireAdmin(ESCROW_ADMIN_ROLES)
  } catch {
    return forbidden('Only admin can refund transactions.')
  }

  try {
    const { escrowId, reason, amountCents } = await request.json()
    if (!escrowId || typeof escrowId !== 'string') return badRequest('escrowId: is required')

    const escrow = await getEscrowTransaction(escrowId)
    if (!escrow) return badRequest('Escrow transaction not found.')
    // A smaller amount used to be accepted and then the whole payment returned
    if (amountCents !== undefined && amountCents !== null && amountCents !== escrow.amount_total_cents) {
      return badRequest('Partial refunds are not supported.')
    }
    if (escrow.status !== 'paid') {
      return badRequest(`Status '${escrow.status}' does not allow refunds.`)
    }

    const result = await refundEscrow(escrow.id, 'paid', { actor: 'admin', actorId: admin.userId, reason: reason ?? 'Admin refund' })
    if (result.refundPending) {
      return apiSuccess({
        refundId: null,
        refundPending: true,
        message: 'Stripe has accepted the refund but not confirmed it yet. Do not repeat it; the status changes when Stripe confirms.',
      }, 202)
    }

    Promise.all([
      enqueue('send_refund_email', {
        transactionId: escrow.id,
        recipientEmail: escrow.customer_email,
        amount: escrow.amount_total_cents,
        reason: reason || 'Admin refund',
      }),
      enqueue('webhook_escrow_status_changed', {
        transactionId: escrow.id,
        statusBefore: 'paid',
        statusAfter: 'refunded',
        metadata: { reason },
      }),
    ]).catch((err) => console.error('[ESCROW REFUND] Error enqueueing jobs:', err))

    const refundId = (await getEscrowTransaction(escrow.id).catch(() => null))?.stripe_refund_id ?? null
    return apiSuccess({
      refundId,
      message: 'Refund successful. Customer will receive funds within 5-10 business days.',
    })
  } catch (err) {
    if (err instanceof EscrowError) return apiError(err.message, err.status)
    console.error('[ESCROW REFUND]', err)
    return internalError('Failed to process refund.')
  }
}

export const POST = withIdempotency(handler)
