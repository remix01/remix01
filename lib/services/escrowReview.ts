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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The database returns no more than this anyway; as many messages mean that there can be more. */
const DISPUTE_MESSAGES_MAX = 1000

/**
 * One dispute for an admin: the escrow, the last dispute record and the messages of its two parties
 * about this request. Null without a dispute record, so that no other conversation can be read.
 */
export async function getDisputeDetails(escrowId: string) {
  if (!UUID.test(escrowId)) return null
  const [escrowResult, disputeResult] = await Promise.all([
    supabaseAdmin.from('escrow_transactions')
      .select('id, status, stripe_capture_status, stripe_release_status, amount_total_cents, commission_cents, user_id, partner_id, customer_email, inquiry_id')
      .eq('id', escrowId).maybeSingle(),
    supabaseAdmin.from('escrow_disputes')
      .select('reason, description, status, resolution, opened_by_role, created_at, resolved_at')
      .eq('escrow_id', escrowId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  const failed = escrowResult.error ?? disputeResult.error
  if (failed) throw new Error(`[ESCROW] dispute: ${failed.message}`)
  const escrow = escrowResult.data
  const dispute = disputeResult.data
  if (!escrow || !dispute) return null

  const { data: inquiry, error: inquiryError } = escrow.inquiry_id
    ? await supabaseAdmin.from('povprasevanja').select('title, narocnik_id').eq('id', escrow.inquiry_id).maybeSingle()
    : { data: null, error: null }
  if (inquiryError) throw new Error(`[ESCROW] dispute request: ${inquiryError.message}`)

  // Older rows know the customer only by e-mail
  const customerId = escrow.user_id ?? inquiry?.narocnik_id ?? null
  const parties = [customerId, escrow.partner_id].filter((id): id is string => !!id)
  const [messages, customer, craftsman] = await Promise.all([
    escrow.inquiry_id && parties.length === 2
      ? supabaseAdmin.from('sporocila').select('id, sender_id, message, created_at')
          .eq('povprasevanje_id', escrow.inquiry_id).in('sender_id', parties).in('receiver_id', parties)
          .order('created_at', { ascending: false }).limit(DISPUTE_MESSAGES_MAX)
      : { data: [], error: null },
    customerId ? supabaseAdmin.from('profiles').select('full_name').eq('id', customerId).maybeSingle() : { data: null, error: null },
    escrow.partner_id ? supabaseAdmin.from('obrtnik_profiles').select('business_name').eq('id', escrow.partner_id).maybeSingle() : { data: null, error: null },
  ])
  const unread = messages.error ?? customer.error ?? craftsman.error
  if (unread) throw new Error(`[ESCROW] dispute messages: ${unread.message}`)

  const names = {
    customer: customer.data?.full_name || escrow.customer_email || 'Neznana stranka',
    craftsman: craftsman.data?.business_name || 'Neznan mojster',
  }
  return {
    escrowId: escrow.id,
    title: inquiry?.title ?? 'Brez naslova',
    status: escrow.status,
    stage: paymentStage(escrow),
    amountCents: escrow.amount_total_cents,
    commissionCents: escrow.commission_cents,
    dispute,
    /** False when there can be more messages, or when a party or the request is not known. */
    messagesComplete: !!escrow.inquiry_id && parties.length === 2 && (messages.data?.length ?? 0) < DISPUTE_MESSAGES_MAX,
    // Oldest first
    messages: [...(messages.data ?? [])].reverse().map((m) => {
      const role = m.sender_id === customerId ? 'customer' as const : 'craftsman' as const
      return { id: m.id, senderId: m.sender_id, role, sender: names[role], body: m.message, sentAt: m.created_at }
    }),
  }
}
