import { supabaseAdmin } from '@/lib/supabase-admin'
import { getEscrowTransaction } from '@/lib/escrow'

/** Records that are not settled; the database allows one per escrow. */
export const UNRESOLVED_DISPUTE = ['open', 'investigating', 'escalated']

interface Decision {
  adminId?: string
  notes?: string
}

type State = { status: string; resolution: string | null }

/**
 * The dispute record follows the escrow, whose final status is written only after Stripe
 * confirmed the money:
 *   investigating = decided, the money is on its way
 *   resolved_*    = the whole refund or transfer is confirmed
 *   open          = an admin has to decide, also again after a failure
 */
function wantedState(escrow: { status: string; stripe_release_status: string | null }): State {
  const { status, stripe_release_status: op } = escrow
  if (status === 'refunded') return { status: 'resolved_narocnik', resolution: 'full_refund' }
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
 * in any order and as often as it likes. A settled record stays; only reopenDispute changes it.
 */
export async function syncDispute(escrowId: string, decision?: Decision): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await supabaseAdmin
      .from('escrow_disputes')
      .select('id, status, resolution, updated_at')
      .eq('escrow_id', escrowId)
      .in('status', UNRESOLVED_DISPUTE)
      .limit(1)
    if (error) throw new Error(`[DISPUTE] read: ${error.message}`)
    const dispute = data?.[0]
    if (!dispute) return

    const escrow = await getEscrowTransaction(escrowId)
    if (!escrow) return
    const wanted = wantedState(escrow)
    if (matches(dispute as State, wanted) && !decision) return

    const { data: saved, error: saveError } = await supabaseAdmin
      .from('escrow_disputes')
      .update({
        ...wanted,
        ...(wanted.status.startsWith('resolved') && { resolved_at: new Date().toISOString() }),
        ...(decision && { resolved_by: decision.adminId ?? null }),
        ...(wanted.status === 'open' && { resolved_by: null }),
        ...(decision?.notes && { admin_notes: decision.notes }),
      })
      .eq('id', dispute.id)
      // Nobody else has written it since we read it
      .eq('updated_at', dispute.updated_at)
      .in('status', UNRESOLVED_DISPUTE)
      .select('id')
    if (saveError) throw new Error(`[DISPUTE] save: ${saveError.message}`)
    // Again, because the escrow or the record may have changed in between
    if (saved?.length) decision = undefined
  }
  throw new Error(`[DISPUTE] ${escrowId} keeps changing`)
}

/** The refund that settled the dispute has failed in the end. Returns false when there was no such dispute. */
export async function reopenDispute(escrowId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('escrow_disputes')
    .update({ status: 'open', resolution: null, resolved_by: null, resolved_at: null })
    .eq('escrow_id', escrowId)
    .eq('status', 'resolved_narocnik')
    .select('id')
  if (error) throw new Error(`[DISPUTE] reopen: ${error.message}`)
  return !!data?.length
}

/** For the cron: records whose escrow moved on although the process or the webhook died in between. */
export async function syncDisputes(onError: (escrowId: string, err: unknown) => void): Promise<number> {
  let count = 0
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
    if (!disputes?.length) return count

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
        count++
      } catch (err) {
        onError(escrow.id, err)
      }
    }
    if (disputes.length < 100) return count
    after = disputes[disputes.length - 1].id
  }
}
