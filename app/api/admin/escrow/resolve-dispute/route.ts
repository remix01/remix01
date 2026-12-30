import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ESCROW_ADMIN_ROLES } from '@/lib/services/escrowAccess'
import { syncDispute } from '@/lib/services/escrowDispute'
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

    const ctx = { actor: 'admin' as const, actorId: admin.userId, reason: `dispute:${resolution}`, adminNotes }
    const result = resolution === 'full_refund'
      ? await refundEscrow(escrowId, 'disputed', ctx)
      : await releaseEscrow(escrowId, 'disputed', ctx)

    // The settlement has already done this; here only to tell the admin when it could not.
    // Reporting a failure would invite a second attempt.
    const recorded = await syncDispute(escrowId).then(() => true, (err: unknown) => {
      console.error('[ADMIN RESOLVE] Dispute record not updated:', { escrowId, error: err instanceof Error ? err.message : err })
      return false
    })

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
      ...(!recorded && { warning: 'Odločitev je izvedena, zapis spora pa se bo posodobil pozneje.' }),
    })
  } catch (err) {
    if (err instanceof EscrowError) return failure(err.message, err.status)
    console.error('[ADMIN RESOLVE]', err)
    return failure('Napaka pri reševanju spora. Stanje v Stripu preverjamo samodejno.', 500)
  }
}
