import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { requireAdmin } from '@/lib/admin-auth'
import { badRequest, forbidden, notFound, unauthorized } from '@/lib/api-response'
import { enqueue } from '@/lib/jobs/queue'
import { withIdempotency } from '@/lib/idempotency/withIdempotency'
import { ESCROW_ADMIN_ROLES, escrowParty, findEscrow } from '@/lib/services/escrowAccess'
import { EscrowError, releaseEscrow } from '@/lib/services/escrowSettlement'

const failure = (message: string, status: number) => NextResponse.json({ success: false, message, error: message }, { status })

/**
 * Pay the craftsman. Body: { escrowId } or { ponudbaId }
 *
 * Allowed for the customer, who confirms the work with this, and for a finance
 * admin. The craftsman cannot release their own payment.
 */
async function handler(request: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return unauthorized()

    const body = await request.json()
    if (!body.escrowId && !body.ponudbaId) return badRequest('escrowId or ponudbaId is required')

    const escrow = await findEscrow(body)
    const isAdmin = await requireAdmin(ESCROW_ADMIN_ROLES).then(() => true, () => false)
    const party = escrow ? escrowParty(escrow, user) : null
    if (!isAdmin && party === null) return notFound('Plačilo ne obstaja.')
    if (!escrow) return notFound('Plačilo ne obstaja.')
    if (party === 'partner' || (!isAdmin && party !== 'customer')) return forbidden('Plačilo lahko sprosti samo naročnik.')

    if (body.ponudbaId && body.ponudbaId !== escrow.ponudba_id) return badRequest('Napačna ponudba.')
    if (escrow.status !== 'paid') {
      const reasons: Record<string, string> = {
        pending: 'Plačilo še ni opravljeno.',
        disputed: 'Transakcija ima odprt spor. Sproščanje ni možno.',
        released: 'Transakcija je že bila sproščena.',
        refunded: 'Transakcija je bila povrnjena.',
        cancelled: 'Plačilo je preklicano ali poteklo.',
        releasing: 'Transakcija je že v obdelavi.',
        resolving: 'Transakcija je že v obdelavi.',
      }
      return failure(reasons[escrow.status] ?? 'Sproščanje ni možno.', 400)
    }

    const actor = party === 'customer' ? 'customer' : 'admin'
    const result = await releaseEscrow(escrow.id, 'paid', { actor, actorId: user.id, reason: 'confirmed' })

    if (result.payoutPending) {
      return NextResponse.json({
        success: true,
        payoutPending: true,
        message: 'Delo je potrjeno. Izplačilo bo izvedeno, ko izvajalec uredi svoj Stripe račun.',
        payoutCents: escrow.payout_cents,
      }, { status: 202 })
    }

    // The payment is done: a failed e-mail must not turn it into an error
    Promise.all([
      enqueue('send_release_email', {
        transactionId: escrow.id,
        recipientEmail: escrow.customer_email,
        amount: escrow.amount_total_cents,
        partnerId: escrow.partner_id,
      }),
      enqueue('webhook_escrow_status_changed', {
        transactionId: escrow.id,
        statusBefore: 'paid',
        statusAfter: 'released',
        metadata: { releasedBy: actor },
      }),
    ]).catch((err) => console.error('[ESCROW RELEASE] Error enqueueing jobs:', err))

    return NextResponse.json({
      success: true,
      message: 'Sredstva sproščena. Izplačilo bo obdelano v 2–5 delovnih dneh.',
      payoutCents: escrow.payout_cents,
    })
  } catch (err) {
    if (err instanceof EscrowError) return failure(err.message, err.status)
    console.error('[ESCROW RELEASE]', err instanceof Error ? err.name : 'unknown')
    return failure('Izplačila ni bilo mogoče potrditi. Stanje preverjamo; ne ponavljajte plačila.', 500)
  }
}

export const POST = withIdempotency(handler, { lockOnly: true })
