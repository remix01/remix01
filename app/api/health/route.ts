import { checkRedisReadiness } from '@/lib/cache/redis-client'
import { NextResponse } from 'next/server'
import { getReadinessReport } from '@/lib/env'
import { getAIGuardStatus } from '@/lib/ai/ai-guard'
import { checkDatabaseReadiness } from '@/lib/supabase/readiness'

export async function GET() {
  const report = getReadinessReport()
  const aiStatus = getAIGuardStatus()
  const [redisReady,databaseReady] = await Promise.all([checkRedisReadiness(),checkDatabaseReadiness()])
  const ready = report.readiness.ok && redisReady && databaseReady
  const status = ready ? 200 : 503

  return NextResponse.json(
    {
      ok: ready,
      redis: {ready:redisReady,status:redisReady?'ready':'degraded'},
      database: {ready:databaseReady,status:databaseReady?'ready':'degraded'},
      service: 'liftgo-web',
      timestamp: new Date().toISOString(),
      liveness: report.liveness,
      readiness: {...report.readiness,ok:ready},
      degraded: {...report.degraded,redis:!redisReady,database:!databaseReady},
      ai: aiStatus,
    },
    { status, headers: { 'Cache-Control': 'no-store, max-age=0' } }
  )
}
