/**
 * Daily: applies the retention deadlines of the privacy policy. Only counts, unless
 * RETENTION_DELETE_ENABLED=true. Protected by CRON_SECRET via withCronGuard.
 */
import { NextResponse } from 'next/server'
import { withCronGuard } from '@/lib/cron/cronGuard'
import { runRetention } from '@/lib/retention'

export const maxDuration = 60

export const GET = withCronGuard({ jobName: 'data-retention', lockTtlSeconds: 120 }, async () => {
  const report = await runRetention()
  console.log(JSON.stringify({ level: 'info', job: 'data-retention', event: 'report', ...report }))
  return NextResponse.json({ ok: true, ...report })
})
