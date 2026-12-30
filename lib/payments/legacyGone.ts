import { NextResponse } from 'next/server'

/**
 * Answer of the payment routes for the old `job` and `payment` tables. Those tables
 * never held a payment; money is handled only by escrow_transactions, where a
 * release and a refund cannot run at the same time.
 */
export function legacyPaymentGone(replacement: string) {
  return NextResponse.json(
    { error: 'Ta pot ni več v uporabi. Denar se zaradi te zahteve ni premaknil.', replacement },
    { status: 410 },
  )
}
