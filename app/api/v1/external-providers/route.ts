import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { findExternalProviders } from '@/lib/external-providers/find'
import { isExternalProvidersEnabled } from '@/lib/external-providers/flags'
import { searchLimiter } from '@/lib/rate-limit/limiters'
import { withRateLimit } from '@/lib/rate-limit/with-rate-limit'

const querySchema = z.object({ categoryId: z.string().uuid(), city: z.string().trim().min(2).max(100) })

/**
 * GET /api/v1/external-providers?categoryId=&city=
 * Businesses without a LiftGO account, when fewer than 3 partners match. An addition to the search:
 * a failure is logged and answered with an empty list.
 */
async function handler(request: NextRequest) {
  if (!isExternalProvidersEnabled()) return NextResponse.json({ providers: [] })

  const query = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
  if (!query.success) return NextResponse.json({ error: 'Neveljavna kategorija ali kraj' }, { status: 400 })

  try {
    return NextResponse.json({ providers: await findExternalProviders(query.data.categoryId, query.data.city) })
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', event: 'external_providers_failed', error: String(error) }))
    return NextResponse.json({ providers: [] })
  }
}

export const GET = withRateLimit(searchLimiter, handler)
