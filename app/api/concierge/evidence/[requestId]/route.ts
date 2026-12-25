import { ok, fail } from '@/lib/api/response'
import { isFlagOn } from '@/lib/concierge/flags'
import { getAuthorizedTrace } from '@/lib/concierge/trace-access'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ requestId: string }> }) {
  if (!isFlagOn('CONCIERGE_EVIDENCE_ENABLED')) return fail('NOT_FOUND', 'Not found', 404)

  try {
    const { requestId } = await params
    const trace = await getAuthorizedTrace(requestId)
    if (!trace) return fail('NOT_FOUND', 'Not found', 404)

    const recommendations = trace.filter((e) => e.event_type === 'match_found').map((e) => e.payload)
    const res = ok({ requestId, recommendations })
    res.headers.set('Cache-Control', 'private, no-store')
    return res
  } catch (error) {
    console.error('[concierge/evidence] GET error:', error instanceof Error ? error.message : 'unknown')
    return fail('INTERNAL_ERROR', 'Evidence unavailable', 500)
  }
}
