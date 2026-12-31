/**
 * Where the money of an accepted offer is. One place for all pages, because an
 * accepted offer is not a payment, and a transfer to the craftsman's Stripe
 * account is not yet money on their bank account (that is a Stripe payout, see
 * lib/craftsman/earnings/service.ts).
 */
export type PaymentStage =
  | 'accepted'    // no payment, or it was cancelled: there is no money
  | 'authorised'  // reserved on the customer's card
  | 'held'        // collected, LiftGO holds it
  | 'waiting'     // the work is confirmed, the transfer has not succeeded yet
  | 'review'      // Stripe and our records disagree, an admin decides
  | 'processing'
  | 'disputed'
  | 'transferred' // on the craftsman's Stripe account
  | 'refunded'

/** stripe_release_status of a refunded escrow whose refund failed later and which cannot be opened again. */
export const REFUND_FAILED = 'refund_failed'

/** stripe_release_status of a released escrow whose transfer was taken back from the craftsman later. */
export const TRANSFER_REVERSED = 'transfer_reversed'

export interface EscrowState {
  status: string
  stripe_capture_status?: string | null
  stripe_release_status?: string | null
}

export function paymentStage(escrow: EscrowState | null | undefined): PaymentStage {
  switch (escrow?.status) {
    case 'paid':
      if (escrow.stripe_release_status === 'review') return 'review'
      if (escrow.stripe_release_status === 'release') return 'waiting'
      return escrow.stripe_capture_status === 'captured' ? 'held' : 'authorised'
    case 'releasing':
    case 'resolving':
      return 'processing'
    case 'disputed':
      return 'disputed'
    case 'released':
      return escrow.stripe_release_status === TRANSFER_REVERSED ? 'review' : 'transferred'
    case 'refunded':
      return escrow.stripe_release_status === REFUND_FAILED ? 'review' : 'refunded'
    default:
      return 'accepted'
  }
}

export const PAYMENT_STAGE_LABELS: Record<PaymentStage, string> = {
  accepted: 'Brez plačila',
  authorised: 'Rezervirano na kartici',
  held: 'V hrambi pri LiftGO',
  waiting: 'Potrjeno, čaka na nakazilo',
  review: 'Potreben pregled',
  processing: 'V obdelavi',
  disputed: 'Spor',
  transferred: 'Nakazano na Stripe',
  refunded: 'Vrnjeno stranki',
}

/** What the customer reads under an accepted offer. */
export const PAYMENT_STAGE_CUSTOMER_TEXT: Record<PaymentStage, string> = {
  accepted: 'Ponudba je sprejeta, plačilo prek LiftGO pa ni opravljeno. Ni sredstev, ki bi jih lahko sprostili.',
  authorised: 'Znesek je rezerviran na vaši kartici. Ko potrdite opravljeno delo, ga prevzamemo in nakažemo mojstru.',
  held: 'Plačilo je prejeto, sredstva hrani LiftGO. Ko potrdite opravljeno delo, jih nakažemo mojstru.',
  waiting: 'Delo ste potrdili. Sredstva hrani LiftGO, nakazilo mojstru še čaka.',
  review: 'Plačilo ročno pregleduje ekipa LiftGO.',
  processing: 'Plačilo je v obdelavi.',
  disputed: 'Odprt je spor. Sredstva ostanejo zadržana do odločitve.',
  transferred: 'Sredstva so nakazana na Stripe račun mojstra.',
  refunded: 'Plačilo je vrnjeno.',
}

/** The customer can release only money that exists and is not already on its way. */
export const canRelease = (stage: PaymentStage) => stage === 'authorised' || stage === 'held'
/** Both parties can object until the money leaves LiftGO. During a review an admin decides already. */
export const canDispute = (stage: PaymentStage | null) => stage === 'authorised' || stage === 'held' || stage === 'waiting'
/** Collected from the customer and still with LiftGO, also during a dispute or while it is processed. */
export const isHeld = (e: EscrowState) =>
  e.stripe_capture_status === 'captured' &&
  (['paid', 'releasing', 'disputed', 'resolving'].includes(e.status) || (e.status === 'refunded' && e.stripe_release_status === REFUND_FAILED))
/** Collected from the customer and not returned. */
export const isReceived = (e: EscrowState) => isHeld(e) || e.status === 'released'
