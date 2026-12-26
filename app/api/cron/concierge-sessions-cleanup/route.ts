/** Daily: deletes concierge sessions older than 24 hours. Protected by CRON_SECRET via withCronGuard. */
import { NextResponse } from 'next/server'
import { deleteExpiredSessions } from '@/lib/concierge/session'
import { withCronGuard } from '@/lib/cron/cronGuard'

export const GET = withCronGuard({ jobName: 'concierge-sessions-cleanup', lockTtlSeconds: 60 }, async () =>
  NextResponse.json({ ok: true, deleted: await deleteExpiredSessions() })
)
