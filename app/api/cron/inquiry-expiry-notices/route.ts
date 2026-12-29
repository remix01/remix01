/**
 * Daily: tells customers that an open inquiry will be cancelled in 7 days. Only counts, unless
 * INQUIRY_EXPIRY_NOTICES_ENABLED=true. Protected by CRON_SECRET via withCronGuard.
 */
import { NextResponse } from 'next/server'
import { withCronGuard } from '@/lib/cron/cronGuard'
import { sendExpiryNotices } from '@/lib/inquiry-expiry'

export const maxDuration = 60

export const GET = withCronGuard({ jobName: 'inquiry-expiry-notices', lockTtlSeconds: 120 }, async () => {
  const report = await sendExpiryNotices()
  console.log(JSON.stringify({ level: 'info', job: 'inquiry-expiry-notices', event: 'report', ...report }))
  return NextResponse.json({ ok: true, ...report })
})
