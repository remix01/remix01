/**
 * Weekly: takes over companies from the public business register. Does nothing unless
 * EXTERNAL_PROVIDERS_SYNC_ENABLED=true. Protected by CRON_SECRET via withCronGuard.
 */
import { NextResponse } from 'next/server'
import { withCronGuard } from '@/lib/cron/cronGuard'
import { ajpesSource } from '@/lib/external-providers/ajpes'
import { isExternalSyncEnabled } from '@/lib/external-providers/flags'
import { syncExternalProviders } from '@/lib/external-providers/sync'

export const maxDuration = 300

export const GET = withCronGuard({ jobName: 'external-providers-sync', lockTtlSeconds: 330 }, async () => {
  if (!isExternalSyncEnabled()) return NextResponse.json({ ok: true, skipped: true, reason: 'disabled' })
  const apiKey = process.env.AJPES_HVD_API_KEY
  if (!apiKey) throw new Error('AJPES_HVD_API_KEY is not configured')

  const report = await syncExternalProviders(ajpesSource(apiKey))
  console.log(JSON.stringify({ level: 'info', job: 'external-providers-sync', event: 'report', ...report }))
  return NextResponse.json({ ok: true, ...report })
})
