import { NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowTransaction, undoUnsavedDispute, updateEscrowStatus } from '@/lib/escrow'
import { checkRateLimit } from '@/lib/rateLimit'
import { validateStringLength, collectErrors } from '@/lib/validation'
import { apiSuccess, badRequest, conflict, internalError, unauthorized } from '@/lib/api-response'
import { enqueue } from '@/lib/jobs/queue'
import { withIdempotency } from '@/lib/idempotency/withIdempotency'
import { syncDispute, UNRESOLVED_DISPUTE } from '@/lib/services/escrowDispute'
import { escrowParty } from '@/lib/services/escrowAccess'

/** True when the insert went through although its response was lost. */
async function disputeWasSaved(escrowId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('escrow_disputes')
    .select('id')
    .eq('escrow_id', escrowId)
    .in('status', UNRESOLVED_DISPUTE)
    .limit(1)
  if (error) throw new Error(error.message)
  return !!data?.length
}

/** A new objection while the payout of the last decision was still waiting: the same record is open again. */
async function reopenWaiting(escrowId: string, party: 'customer' | 'partner', reason: string, details?: string) {
  await syncDispute(escrowId)
  const disputes = () => supabaseAdmin.from('escrow_disputes')
  const { data, error } = await disputes().select('id, description').eq('escrow_id', escrowId).in('status', UNRESOLVED_DISPUTE).limit(1)
  if (error) throw new Error(error.message)
  if (!data?.length) return
  const description = [data[0].description, `Ponovno odprl ${party === 'partner' ? 'obrtnik' : 'naročnik'}: ${reason}`, details].filter(Boolean).join('\n\n')
  const { error: saveError } = await disputes().update({ description }).eq('id', data[0].id)
  if (saveError) throw new Error(saveError.message)
}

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
    // 'disputed' may also mean that an earlier attempt stopped before its record was
    // saved, or a chargeback. The insert below adds the record; a unique index
    // refuses a second open one.
    if (escrow.status !== 'paid' && escrow.status !== 'disputed') {
      return badRequest('Disputes are only allowed for paid transactions.')
    }

    // Status first: from here on nobody can release it.
    // stripe_release_status is cleared so that an earlier, still unpaid release
    // is not repeated by the payout cron.
    const metadata = { reason: reason.trim(), openedBy }
    if (escrow.status === 'paid') {
      await updateEscrowStatus({
        transactionId: escrow.id,
        newStatus: 'disputed',
        actor: openedBy,
        actorId: user.id,
        extraFields: { stripe_release_status: null },
        metadata,
      })
    }

    const { error: disputeErr } = await supabaseAdmin.from('escrow_disputes').insert({
      escrow_id: escrow.id,
      opened_by: user.id,
      opened_by_role: openedBy === 'partner' ? 'obrtnik' : 'narocnik',
      reason: reason.trim(),
      description: description?.trim() || null,
      status: 'open',
    })
    if (disputeErr?.code === '23505') {
      if (escrow.status !== 'paid') return conflict('A dispute is already open for this transaction.')
      await reopenWaiting(escrow.id, openedBy, reason.trim(), description?.trim())
    } else if (disputeErr && !(await disputeWasSaved(escrow.id))) {
      if (escrow.status === 'paid') await undoUnsavedDispute(escrow)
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
