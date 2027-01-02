import { NextResponse } from 'next/server'
import { requireAdmin, toAdminAuthFailure } from '@/lib/admin-auth'
import { getEscrowCases } from '@/lib/services/escrowReview'

export async function GET() {
  try {
    await requireAdmin()

    const result = (await getEscrowCases()).filter(({ dispute }) => dispute).map((job: any) => ({
      ok: true,
      id: job.id,
      // The name stays for callers; the id is that of the escrow
      jobId: job.id,
      jobTitle: job.title,
      customer: { name: job.customer, email: job.customer },
      craftworker: { name: job.craftsman, email: '' },
      amount: job.amountCents / 100,
      platformFee: (job.amountCents - job.payoutCents) / 100,
      disputeReason: job.dispute.reason,
      createdAt: job.dispute.createdAt,
      daysOpen: Math.floor((Date.now() - new Date(job.dispute.createdAt).getTime()) / (1000 * 60 * 60 * 24)),
      violationCount: 0,
    }))

    return NextResponse.json(result)
  } catch (error) {
    console.error('[API] Failed to fetch disputes:', error)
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

    return NextResponse.json(
      {
        ok: false,
        error: 'Internal server error',
        canonical_error: {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        },
      },
      { status: 500 }
    )
  }
}
