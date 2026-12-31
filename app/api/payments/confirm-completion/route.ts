import { legacyPaymentGone } from '@/lib/payments/legacyGone'

export const POST = async () => legacyPaymentGone('/api/escrow/release')
