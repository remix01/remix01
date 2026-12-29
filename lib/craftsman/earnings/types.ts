export interface EarningsStatisticsDto {
  thisMonthEarnings: number
  totalEarnings: number
  paidOrdersCount: number
  pendingPayouts: number
}

/** A transfer to the craftsman's Stripe account. */
export interface EarningsPayoutDto {
  id: string
  created_at: string
  amount: number
  amount_eur: number
  ponudba_id: string | null
}

/** A payout from the craftsman's Stripe account to their bank. */
export interface EarningsBankPayoutDto {
  id: string
  amount: number
  status: string
  arrival_date: string
}

export interface EarningsResponseDto {
  stripeAccountId: string | null
  stripeOnboardingComplete: boolean
  subscriptionPlan: string
  statistics: EarningsStatisticsDto
  recentPayouts: EarningsPayoutDto[]
  /** Null when Stripe could not be asked */
  bankPayouts: EarningsBankPayoutDto[] | null
}
