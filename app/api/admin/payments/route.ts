import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isHeld, isReceived, paymentStage, REFUND_FAILED } from '@/lib/payments/stage'
import { requireAdmin, toAdminAuthFailure } from '@/lib/admin-auth'

export async function GET() {
  try {
    await requireAdmin()

    const [{ data: escrows, error: escrowError }, { data: released, error: releasedError }] = await Promise.all([
      supabaseAdmin
        .from('escrow_transactions')
        .select('id, created_at, partner_id, amount_total_cents, status, stripe_capture_status, stripe_release_status, notes')
        .order('created_at', { ascending: false })
        .limit(100),
      // On its own: the escrow of a new transfer can be older than the latest 100
      supabaseAdmin
        .from('escrow_transactions')
        .select('id, created_at, released_at, partner_id, payout_cents, stripe_transfer_id')
        .eq('status', 'released')
        .order('released_at', { ascending: false, nullsFirst: false })
        .limit(100),
    ])

    if (escrowError) throw escrowError
    if (releasedError) throw releasedError

    const partnerIds = [...new Set([...(escrows ?? []), ...(released ?? [])].map((e) => e.partner_id).filter((id): id is string => !!id))]
    const { data: partners, error: partnersError } = partnerIds.length
      ? await supabaseAdmin.from('obrtnik_profiles').select('id, business_name').in('id', partnerIds)
      : { data: [], error: null }
    if (partnersError) throw partnersError
    const names = new Map<string, string | null>((partners ?? []).map((p) => [p.id, p.business_name] as const))
    const nameOf = (id: string | null) => (id && names.get(id)) || 'Unknown'

    const transactions = (escrows ?? []).map((e) => ({
      id: e.id,
      created_at: e.created_at,
      stranka_name: 'Stranka',
      obrtnik_name: nameOf(e.partner_id),
      amount: e.amount_total_cents / 100,
      payment_status: paymentStage(e),
      held: isHeld(e),
      received: isReceived(e),
      review_note: ['review', REFUND_FAILED].includes(e.stripe_release_status ?? '') ? e.notes : null,
    }))

    // Transfers to the craftsmen's Stripe accounts, not payouts to their banks
    const payouts = (released ?? []).map((e) => ({
      id: e.id,
      created_at: e.released_at ?? e.created_at,
      craftsman_name: nameOf(e.partner_id),
      amount: e.payout_cents / 100,
      stripe_transfer_id: e.stripe_transfer_id || '',
    }))

    return NextResponse.json({ ok: true, transactions, payouts })
  } catch (error: unknown) {
    console.error('[admin/payments] error:', error)
    const authFailure = toAdminAuthFailure(error)
    if (authFailure.code === 'UNAUTHORIZED' || authFailure.code === 'FORBIDDEN') {
      return NextResponse.json(
        {
          ok: false,
          error: authFailure.message,
          canonical_error: {
            code: authFailure.code,
            message: authFailure.message,
          },
        },
        { status: authFailure.status }
      )
    }

    const message = (error as any)?.message || 'Failed to fetch payment data'
    return NextResponse.json(
      {
        ok: false,
        error: message,
        canonical_error: {
          code: 'INTERNAL_ERROR',
          message,
        },
      },
      { status: 500 }
    )
  }
}
