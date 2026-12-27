'use client'

import { useEffect, useState } from 'react'
import { Analytics } from '@vercel/analytics/next'
import { SpeedInsights } from '@vercel/speed-insights/next'
import { getAnalyticsConsent, onAnalyticsConsent } from '@/lib/analytics-consent'

/** The scripts stay on the page after a refusal, so each event is checked as it is sent. */
const onlyWithConsent = <T,>(event: T): T | null => (getAnalyticsConsent() === 'accepted' ? event : null)

/** Vercel visit and speed statistics, loaded once the visitor accepts analytics. */
export function VercelInsights() {
  const [allowed, setAllowed] = useState(false)
  useEffect(() => onAnalyticsConsent(() => setAllowed(true)), [])

  if (!allowed) return null
  return (
    <>
      <Analytics beforeSend={onlyWithConsent} />
      <SpeedInsights beforeSend={onlyWithConsent} />
    </>
  )
}
