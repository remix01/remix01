import { Job } from '../queue'
import { refundEscrow } from '@/lib/services/escrowSettlement'

/**
 * Return the escrow money to the customer.
 * Stripe and the escrow status are changed together in escrowSettlement.ts.
 */
export async function handleStripeCancel(job: Job): Promise<void> {
  const { escrowId, reason } = job.data
  if (!escrowId) throw new Error('Missing escrowId in job data')
  await refundEscrow(escrowId, 'paid', { actor: 'system', actorId: 'job', reason })
}
