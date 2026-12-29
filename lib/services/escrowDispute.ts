import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowTransaction } from '@/lib/escrow'
import { REFUND_FAILED } from '@/lib/payments/stage'

/** Records that are not settled; the database allows one per escrow. */
export const UNRESOLVED_DISPUTE = ['open', 'investigating', 'escalated']


/** An admin's decision, saved on the escrow (metadata.dispute_decision) together with the claim. */
export type DisputeDecision = {
  resolution: 'full_refund' | 'release_to_obrtnik'
  by: string | null
  notes: string | null
}

type EscrowState = { status: string; stripe_release_status: string | null }

/** Such an escrow must have an unresolved record. */
const isDisputed = (e: EscrowState) =>
  ['disputed', 'resolving'].includes(e.status) || (e.status === 'refunded' && e.stripe_release_status === REFUND_FAILED)
const DISPUTED_FILTER = `status.in.(disputed,resolving),and(status.eq.refunded,stripe_release_status.eq.${REFUND_FAILED})`

type State = { status: string; resolution: string | null }

/**
 * The dispute record follows the escrow, whose final status is written only after Stripe
 * confirmed the money:
 *   investigating = decided, the money is on its way
 *   resolved_*    = the whole refund or transfer is confirmed
 *   open          = an admin has to decide, also again after a failure
 */
function wantedState(escrow: EscrowState): State {
  const { status, stripe_release_status: op } = escrow
  if (status === 'refunded' && op !== REFUND_FAILED) return { status: 'resolved_narocnik', resolution: 'full_refund' }
  if (status === 'released') return { status: 'resolved_obrtnik', resolution: 'release_to_obrtnik' }
  // 'paid' with a release: decided, the payout cron repeats it until the craftsman can be paid
  if (status === 'releasing' || status === 'resolving' || (status === 'paid' && op === 'release')) {
    return { status: 'investigating', resolution: op === 'refund' ? 'full_refund' : 'release_to_obrtnik' }
  }
  return { status: 'open', resolution: null }
}

/** An admin may be looking into a dispute without having decided; that stays. */
const matches = (dispute: State, wanted: State) =>
  dispute.resolution === wanted.resolution && (dispute.status === wanted.status || wanted.status === 'open')

/**
 * Brings the record in line with the escrow. Every path calls it (settlement, webhook, cron),
 * in any order and as often as it likes. A settled record stays, unless the escrow is not settled
 * (any more): a refund can fail after it had succeeded, also while this function is running.
 */
export async function syncDispute(escrowId: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await supabaseAdmin
      .from('escrow_disputes')
      .select('id, status, resolution, updated_at')
      .eq('escrow_id', escrowId)
      .in('status', UNRESOLVED_DISPUTE)
      .limit(1)
    if (error) throw new Error(`[DISPUTE] read: ${error.message}`)
    const dispute = data?.[0]

    const escrow = await getEscrowTransaction(escrowId)
    if (!escrow) return
    const wanted = wantedState(escrow)
    if (!dispute) {
      // Also the check after our own write below: the escrow may have been opened again just before it
      if (!isDisputed(escrow) || !(await reopenDispute(escrowId))) return
      continue
    }
    if (matches(dispute as State, wanted)) return
    const made = (escrow.metadata as { dispute_decision?: DisputeDecision } | null)?.dispute_decision
    // An old decision for the other party does not explain this result
    const decision = made?.resolution === wanted.resolution ? made : undefined

    const { error: saveError } = await supabaseAdmin
      .from('escrow_disputes')
      .update({
        ...wanted,
        ...(wanted.status.startsWith('resolved') && { resolved_at: new Date().toISOString() }),
        ...(wanted.status === 'open'
          ? { resolved_by: null }
          : decision && { resolved_by: decision.by, admin_notes: decision.notes }),
      })
      .eq('id', dispute.id)
      // Nobody else has written it since we read it
      .eq('updated_at', dispute.updated_at)
      .in('status', UNRESOLVED_DISPUTE)
    if (saveError) throw new Error(`[DISPUTE] save: ${saveError.message}`)
    // Again, because the escrow or the record may have changed in between
  }
  throw new Error(`[DISPUTE] ${escrowId} keeps changing`)
}

/** The refund that settled the dispute is not valid. Returns false when there was no such dispute. */
async function reopenDispute(escrowId: string): Promise<boolean> {
  // Only the last one: older ones may exist, and the database allows one unresolved record
  const { data: closed, error: readError } = await supabaseAdmin
    .from('escrow_disputes')
    .select('id')
    .eq('escrow_id', escrowId)
    .eq('status', 'resolved_narocnik')
    .order('created_at', { ascending: false })
    .limit(1)
  if (readError) throw new Error(`[DISPUTE] closed: ${readError.message}`)
  if (!closed?.length) return false
  const { data, error } = await supabaseAdmin
    .from('escrow_disputes')
    .update({ status: 'open', resolution: null, resolved_by: null, resolved_at: null })
    .eq('id', closed[0].id)
    .eq('status', 'resolved_narocnik')
    .select('id')
  if (error) throw new Error(`[DISPUTE] reopen: ${error.message}`)
  return !!data?.length
}

type OnError = (escrowId: string, err: unknown) => void

/** For the cron: records and escrows that differ because the process or the webhook died in between. */
export async function syncDisputes(onError: OnError): Promise<void> {
  await syncUnresolved(onError)
  await syncWronglyClosed(onError)
}

async function syncUnresolved(onError: OnError): Promise<void> {
  let after: string | undefined
  for (;;) {
    let query = supabaseAdmin
      .from('escrow_disputes')
      .select('id, escrow_id, status, resolution')
      .in('status', UNRESOLVED_DISPUTE)
      .not('escrow_id', 'is', null)
    if (after) query = query.gt('id', after)
    const { data: disputes, error } = await query.order('id').limit(100)
    if (error) throw new Error(`[DISPUTE] list: ${error.message}`)
    if (!disputes?.length) return

    const { data: escrows, error: escrowError } = await supabaseAdmin
      .from('escrow_transactions')
      .select('id, status, stripe_release_status')
      .in('id', disputes.map((d) => d.escrow_id!))
    if (escrowError) throw new Error(`[DISPUTE] escrows: ${escrowError.message}`)
    const byId = new Map((escrows ?? []).map((e) => [e.id, e]))

    for (const dispute of disputes) {
      const escrow = byId.get(dispute.escrow_id!)
      if (!escrow || matches(dispute as State, wantedState(escrow))) continue
      try {
        await syncDispute(escrow.id)
      } catch (err) {
        onError(escrow.id, err)
      }
    }
    if (disputes.length < 100) return
    after = disputes[disputes.length - 1].id
  }
}

/** Disputed escrows without an unresolved record: a refund failed late and the record stayed closed. */
async function syncWronglyClosed(onError: OnError): Promise<void> {
  let after: string | undefined
  for (;;) {
    let query = supabaseAdmin.from('escrow_transactions').select('id').or(DISPUTED_FILTER)
    if (after) query = query.gt('id', after)
    const { data: escrows, error } = await query.order('id').limit(100)
    if (error) throw new Error(`[DISPUTE] disputed escrows: ${error.message}`)
    if (!escrows?.length) return

    const { data: unresolved, error: disputeError } = await supabaseAdmin
      .from('escrow_disputes')
      .select('escrow_id')
      .in('escrow_id', escrows.map((e) => e.id))
      .in('status', UNRESOLVED_DISPUTE)
    if (disputeError) throw new Error(`[DISPUTE] unresolved: ${disputeError.message}`)
    const known = new Set((unresolved ?? []).map((d) => d.escrow_id))

    for (const { id } of escrows) {
      if (!known.has(id)) await syncDispute(id).catch((err: unknown) => onError(id, err))
    }
    if (escrows.length < 100) return
    after = escrows[escrows.length - 1].id
  }
}
