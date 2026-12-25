import { ok, fail } from '@/lib/api/response'
import { isFlagOn } from '@/lib/concierge/flags'
import { getAuthorizedTrace } from '@/lib/concierge/trace-access'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ requestId: string }> }) {
  if (!isFlagOn('CONCIERGE_TRACE_ENABLED')) return fail('NOT_FOUND', 'Not found', 404)

  try {
    const { requestId } = await params
    const trace = await getAuthorizedTrace(requestId)
    if (!trace) return fail('NOT_FOUND', 'Not found', 404)

    const res = ok({ requestId, events: trace })
    res.headers.set('Cache-Control', 'private, no-store')
    return res
  } catch (error) {
    console.error('[concierge/trace] GET error:', error instanceof Error ? error.message : 'unknown')
    return fail('INTERNAL_ERROR', 'Trace unavailable', 500)
  }
}
