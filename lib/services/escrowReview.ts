import type Stripe from 'stripe'
import { writeAuditLog } from '@/lib/escrow'
import { paymentStage, REFUND_FAILED, TRANSFER_REVERSED, type PaymentStage } from '@/lib/payments/stage'
import { UNRESOLVED_DISPUTE } from '@/lib/services/escrowDispute'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Stripe took back a transfer that had already closed the escrow. An admin has to look into it:
 * the escrow stays released, because nothing proves that the customer got the money. No money moves here.
 */
export async function transferReversed(
  escrow: { id: string; status: string; stripe_transfer_id: string | null },
  transfer: Pick<Stripe.Transfer, 'id' | 'amount' | 'amount_reversed'>,
  stripeEventId: string,
): Promise<void> {
  // The running settlement may be just about to record this transfer: Stripe sends the event again
  if (['releasing', 'resolving'].includes(escrow.status)) {
    throw new Error(`[ESCROW] transfer ${transfer.id} reversed while ${escrow.id} is ${escrow.status}, needs Stripe retry`)
  }
  // An open escrow is checked against Stripe before every payout
  if (escrow.status !== 'released' || escrow.stripe_transfer_id !== transfer.id || !transfer.amount_reversed) return

  const euros = (cents: number) => `${(cents / 100).toFixed(2)} EUR`
  const { data, error } = await supabaseAdmin
    .from('escrow_transactions')
    .update({
      stripe_release_status: TRANSFER_REVERSED,
      notes: `Nakazilo ${transfer.id} je bilo pozneje razveljavljeno: ${euros(transfer.amount_reversed)} od ${euros(transfer.amount)}. Stranki denar s tem ni vrnjen.`,
    })
    .eq('id', escrow.id)
    .eq('status', 'released')
    .select('id')
  if (error) throw new Error(`[ESCROW] reversed transfer: ${error.message}`)
  if (!data?.length) return

  console.error(`[ESCROW] transfer ${transfer.id} of ${escrow.id} was reversed after the payout`)
  await writeAuditLog({
    transactionId: escrow.id,
    eventType: 'transfer_reversed',
    actor: 'system',
    statusBefore: 'released',
    statusAfter: 'released',
    amountCents: transfer.amount_reversed,
    stripeEventId,
    metadata: { transferId: transfer.id },
  })
}

export interface EscrowCase {
  id: string
  title: string
  customer: string
  craftsman: string
  amountCents: number
  payoutCents: number
  stage: PaymentStage
  /** Why an admin has to look at it, when Stripe and our records disagree. */
  note: string | null
  dispute: { reason: string; description: string | null; openedBy: string | null; createdAt: string } | null
  /** An admin can decide now. */
  open: boolean
}

const PAGE = 200

/** Everything that waits for an admin: disputes, and payments on which Stripe and our records disagree. */
export async function getEscrowCases(): Promise<EscrowCase[]> {
  // A reversed transfer stays here for good, so a limit would hide newer disputes behind old cases
  const cases: EscrowCase[] = []
  for (;;) {
    const page = await casesFrom(cases.length)
    cases.push(...page)
    if (page.length < PAGE) return cases
  }
}

async function casesFrom(start: number): Promise<EscrowCase[]> {
  const { data: escrows, error } = await supabaseAdmin
    .from('escrow_transactions')
    .select('id, status, stripe_capture_status, stripe_release_status, notes, amount_total_cents, payout_cents, customer_email, partner_id, inquiry_id')
    .or(`status.in.(disputed,resolving),stripe_release_status.in.(review,${REFUND_FAILED},${TRANSFER_REVERSED})`)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .range(start, start + PAGE - 1)
  if (error) throw new Error(`[ESCROW] cases: ${error.message}`)
  if (!escrows.length) return []

  const ids = (values: (string | null)[]) => [...new Set(values.filter((id): id is string => !!id))]
  const [disputes, craftsmen, inquiries] = await Promise.all([
    supabaseAdmin.from('escrow_disputes').select('escrow_id, reason, description, opened_by_role, created_at')
      .in('escrow_id', escrows.map((e) => e.id)).in('status', UNRESOLVED_DISPUTE),
    supabaseAdmin.from('obrtnik_profiles').select('id, business_name').in('id', ids(escrows.map((e) => e.partner_id))),
    supabaseAdmin.from('povprasevanja').select('id, title').in('id', ids(escrows.map((e) => e.inquiry_id))),
  ])
  const failed = disputes.error ?? craftsmen.error ?? inquiries.error
  if (failed) throw new Error(`[ESCROW] cases: ${failed.message}`)

  return escrows.map((e) => {
    const dispute = disputes.data?.find((d) => d.escrow_id === e.id)
    const stage = paymentStage(e)
    return {
      id: e.id,
      title: inquiries.data?.find((i) => i.id === e.inquiry_id)?.title ?? 'Brez naslova',
      customer: e.customer_email,
      craftsman: craftsmen.data?.find((c) => c.id === e.partner_id)?.business_name ?? 'Neznan mojster',
      amountCents: e.amount_total_cents,
      payoutCents: e.payout_cents,
      stage,
      note: stage === 'review' || e.stripe_release_status === 'review' ? e.notes : null,
      dispute: dispute
        ? { reason: dispute.reason, description: dispute.description, openedBy: dispute.opened_by_role, createdAt: dispute.created_at }
        : null,
      open: e.status === 'disputed',
    }
  })
}
