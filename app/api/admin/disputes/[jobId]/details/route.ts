import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin, toAdminAuthFailure } from '@/lib/admin-auth'
import { getDisputeDetails } from '@/lib/services/escrowReview'

interface RouteContext {
  /** The id of the escrow, as /api/admin/disputes returns it. */
  params: Promise<{ jobId: string }>
}

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    await requireAdmin()
  } catch (error) {
    const { status, message } = toAdminAuthFailure(error)
    return NextResponse.json({ error: message }, { status })
  }

  try {
    const { jobId } = await context.params
    const details = await getDisputeDetails(jobId)
    if (!details) return NextResponse.json({ error: 'Dispute not found' }, { status: 404 })

    return NextResponse.json({
      messages: details.messages.map(({ id, sender, body, sentAt }) => ({ id, sender, body, isBlocked: false, sentAt })),
      messagesComplete: details.messagesComplete,
      // Recorded only for conversations of the old system
      violations: [],
      payment: {
        amount: details.amountCents / 100,
        platformFee: details.commissionCents / 100,
        status: details.status,
      },
      dispute: {
        reason: details.dispute.reason,
        description: details.dispute.description,
        status: details.dispute.status,
        openedBy: details.dispute.opened_by_role,
        createdAt: details.dispute.created_at,
      },
    })
  } catch (error) {
    console.error('[API] Failed to fetch dispute details:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
