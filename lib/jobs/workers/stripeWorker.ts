import { Job } from '../queue'
import { handleStripeCapture } from './stripeCapture'
import { handleStripeRelease } from './stripeRelease'

interface StripeJobPayload {
  escrowId?: string
  /** Older name of escrowId */
  transactionId?: string
  amountCents?: number
  reason?: string
}

/** Jobs stripe_capture_payment and stripe_refund_payment */
export async function handleStripeJob(job: Job<StripeJobPayload> & { type?: string }): Promise<void> {
  const data = { ...job.data, escrowId: job.data.escrowId ?? job.data.transactionId }
  switch (job.type) {
    case 'stripe_capture_payment':
      return handleStripeCapture({ ...job, data } as Job)
    case 'stripe_refund_payment':
      if (data.amountCents) throw new Error('[STRIPE] Partial refund is not supported')
      return handleStripeRelease({ ...job, data } as Job)
    default:
      throw new Error(`Unknown Stripe job type: ${job.type}`)
  }
}
