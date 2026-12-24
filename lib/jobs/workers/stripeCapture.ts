import { Job } from '../queue'
import { secureFunds } from '@/lib/services/escrowSettlement'

/**
 * Collect the authorised money and hold it. This does not pay the craftsman.
 * Stripe and the escrow status are changed together in escrowSettlement.ts.
 */
export async function handleStripeCapture(job: Job): Promise<void> {
  const { escrowId } = job.data
  if (!escrowId) throw new Error('Missing escrowId in stripe capture job')
  await secureFunds(escrowId)
}
