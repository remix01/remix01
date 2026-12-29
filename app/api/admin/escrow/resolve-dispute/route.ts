import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { ESCROW_ADMIN_ROLES } from '@/lib/services/escrowAccess'
import { EscrowError, refundEscrow, releaseEscrow } from '@/lib/services/escrowSettlement'

const failure = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })

/** Body: { escrowId, resolution: 'full_refund' | 'release_to_partner', adminNotes? } */
export async function POST(request: NextRequest) {
  let admin
  try {
    admin = await requireAdmin(ESCROW_ADMIN_ROLES)
  } catch {
    return failure('Samo admin.', 403)
  }

  try {
    const { escrowId, resolution, adminNotes } = await request.json()
    // Checked before anything is claimed
    if (!escrowId || typeof escrowId !== 'string') return failure('Manjka escrowId.', 400)
    if (resolution === 'partial_refund') return failure('Delno vračilo ni podprto.', 400)
    if (resolution !== 'full_refund' && resolution !== 'release_to_partner') return failure('Neveljavna odločitev.', 400)

    const ctx = { actor: 'admin' as const, actorId: admin.userId, reason: `dispute:${resolution}` }
    const result = resolution === 'full_refund'
      ? await refundEscrow(escrowId, 'disputed', ctx)
      : await releaseEscrow(escrowId, 'disputed', ctx)

    const { error } = await supabaseAdmin
      .from('escrow_disputes')
      .update({
        status: resolution === 'full_refund' ? 'resolved_narocnik' : 'resolved_obrtnik',
        resolution: resolution === 'full_refund' ? 'full_refund' : 'release_to_obrtnik',
        admin_notes: adminNotes ?? null,
        resolved_by: admin.userId,
        resolved_at: new Date().toISOString(),
      })
      .eq('escrow_id', escrowId)
    // The money is settled; reporting a failure here would invite a second attempt
    if (error) console.error('[ADMIN RESOLVE] Dispute record not updated:', { escrowId, error: error.message })

    return NextResponse.json({
      success: true,
      resolution,
      newStatus: result.status,
      ...(result.payoutPending && {
        payoutPending: true,
        message: 'Odločitev je shranjena. Izplačilo bo izvedeno, ko izvajalec uredi svoj Stripe račun.',
      }),
      ...(result.refundPending && {
        refundPending: true,
        message: 'Odločitev je shranjena. Stripe vračila še ni potrdil; ne ponavljajte ga.',
      }),
      ...(error && { warning: 'Denar je urejen, zapisa spora pa ni bilo mogoče posodobiti.' }),
    })
  } catch (err) {
    if (err instanceof EscrowError) return failure(err.message, err.status)
    console.error('[ADMIN RESOLVE]', err)
    return failure('Napaka pri reševanju spora. Stanje v Stripu preverjamo samodejno.', 500)
  }
}
