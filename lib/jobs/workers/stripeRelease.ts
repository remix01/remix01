import { Job } from '../queue'
import { refundEscrow } from '@/lib/services/escrowSettlement'

/**
 * Despite its name this job gives the held money back to the customer (action
 * 'cancel' or 'refund'; which of the two is needed is decided by Stripe's state).
 * Stripe and the escrow status are changed together in escrowSettlement.ts.
 */
export async function handleStripeRelease(job: Job): Promise<void> {
  const { escrowId, reason } = job.data
  if (!escrowId) throw new Error('Missing escrowId in stripe release job')
  await refundEscrow(escrowId, 'paid', { actor: 'system', actorId: 'job', reason })
}
