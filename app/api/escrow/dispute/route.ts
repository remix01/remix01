import { NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowTransaction, updateEscrowStatus } from '@/lib/escrow'
import { checkRateLimit } from '@/lib/rateLimit'
import { validateStringLength, collectErrors } from '@/lib/validation'
import { apiSuccess, badRequest, conflict, internalError, unauthorized } from '@/lib/api-response'
import { enqueue } from '@/lib/jobs/queue'
import { withIdempotency } from '@/lib/idempotency/withIdempotency'
import { escrowParty } from '@/lib/services/escrowAccess'

/** Stops the payout until an admin decides. Only for the two parties. */
async function handler(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return unauthorized()

    const { allowed, retryAfter } = await checkRateLimit(`dispute:${user.id}`, 3, 60_000)
    if (!allowed) return badRequest(`Too many requests. Try again in ${retryAfter}s.`)

    const { escrowId, reason, description } = await request.json()
    const validationErrors = collectErrors(
      validateStringLength(reason, 'reason', 10, 1000),
      validateStringLength(escrowId, 'escrowId', 1, 100)
    )
    if (validationErrors.length > 0) {
      return badRequest(validationErrors.map(e => `${e.field}: ${e.message}`).join('; '))
    }

    const escrow = await getEscrowTransaction(escrowId)
    const openedBy = escrow ? escrowParty(escrow, user) : null
    // Outsiders get the same answer as for a transaction that does not exist
    if (!escrow || !openedBy) return badRequest('Escrow transaction not found.')
    if (escrow.status !== 'paid') {
      return escrow.status === 'disputed'
        ? conflict('A dispute is already open for this transaction.')
        : badRequest('Disputes are only allowed for paid transactions.')
    }

    // Status first: from here on neither the customer nor the cron can release it.
    // stripe_release_status is cleared so that an earlier, still unpaid release
    // is not repeated by the payout cron.
    const metadata = { reason: reason.trim(), openedBy }
    await updateEscrowStatus({
      transactionId: escrow.id,
      newStatus: 'disputed',
      actor: openedBy,
      actorId: user.id,
      extraFields: { stripe_release_status: null },
      metadata,
    })

    const { error: disputeErr } = await supabaseAdmin.from('escrow_disputes').insert({
      escrow_id: escrow.id,
      opened_by: user.id,
      opened_by_role: openedBy === 'partner' ? 'obrtnik' : 'narocnik',
      reason: reason.trim(),
      description: description?.trim() || null,
      status: 'open',
    })
    if (disputeErr) {
      await updateEscrowStatus({
        transactionId: escrow.id,
        newStatus: 'paid',
        actor: 'system',
        metadata: { reason: 'dispute_not_saved' },
      })
      if (disputeErr.code === '23505') return conflict('This transaction already had a dispute.')
      throw new Error(disputeErr.message)
    }

    Promise.all([
      enqueue('send_dispute_email', {
        transactionId: escrow.id,
        recipientEmail: escrow.customer_email,
        reason: `${openedBy === 'partner' ? 'Partner' : 'Customer'} opened a dispute: ${reason}`,
      }),
      enqueue('webhook_escrow_status_changed', {
        transactionId: escrow.id,
        statusBefore: 'paid',
        statusAfter: 'disputed',
        metadata: { openedBy, reason, description, partnerId: escrow.partner_id },
      }),
    ]).catch((err) => console.error('[ESCROW DISPUTE] Error enqueueing jobs:', err))

    return apiSuccess({ message: 'Dispute opened. Our team will review within 24 hours.' })
  } catch (err) {
    console.error('[ESCROW DISPUTE]', err)
    return internalError('Failed to open dispute.')
  }
}

export const POST = withIdempotency(handler)
