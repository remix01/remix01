import { createHash } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { executeAgent } from '@/lib/ai/orchestrator'
import { executeRedisOperation } from '@/lib/cache/redis-client'
import { validateAIRequest } from '@/lib/ai/ai-security-middleware'
import { offersAnalysisSchema, parseAnalysis } from '@/lib/ai/analysis-output'
import { getRequestAccess } from '@/lib/ai/request-access'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { asData, withData } from '@/lib/ai/untrusted'
import { OFFERS_MAX, comparisonWarnings, fitOffers } from '@/lib/ai/offers-prompt'

/** More rows do not fit in the answer, which would then be cut and refused. */
const TABLE_MAX = 20

export async function POST(req: NextRequest) {
  try {
    const security = await validateAIRequest(req, { agentType: 'offer_comparison' })
    if ('error' in security) return security.error
    const { context: secCtx } = security

    const body = await req.json()
    const inquiryId = body?.inquiryId
    const requested: unknown[] = Array.isArray(body?.offers) ? body.offers : []
    // Only the ids are used; prices and texts come from the database.
    const offerIds = new Set(requested.map((offer) => (offer as { id?: unknown } | null)?.id))

    if (typeof inquiryId !== 'string' || !inquiryId || offerIds.size === 0) {
      return NextResponse.json({ success: false, error: 'inquiryId in offers sta obvezna.' }, { status: 400 })
    }

    // The same answer for a request that does not exist and one that belongs to someone else
    const notFound = () => NextResponse.json({ success: false, error: 'Ponudbe niso bile najdene.' }, { status: 404 })
    if ((await getRequestAccess(secCtx.userId, inquiryId)) !== 'owner') return notFound()

    const { data: rows, error: offersError } = await supabaseAdmin
      .from('ponudbe')
      .select('id, message, price_estimate, price_type, obrtnik:obrtnik_profiles(avg_rating)')
      .eq('povprasevanje_id', inquiryId)
      .order('id')
    if (offersError) throw new Error(offersError.message)

    const offers = (rows ?? [])
      .filter((row) => offerIds.has(row.id))
      .map(({ obrtnik, ...offer }) => ({
        ...offer,
        rating: (obrtnik as { avg_rating?: number | null } | null)?.avg_rating ?? null,
      }))
    if (offers.length === 0) return notFound()

    // The hash changes the key when an offer is edited
    const signature = createHash('sha256').update(JSON.stringify(offers)).digest('hex').slice(0, 16)
    const cacheKey = `ai:offers-analysis:v3:${secCtx.userId}:${inquiryId}:${signature}`

    // Redis returns stored JSON already parsed
    const cached = await executeRedisOperation<unknown>(
      (redis) => redis.get(cacheKey),
      null,
      'offers-analysis:get'
    )

    if (cached) return NextResponse.json({ success: true, data: cached, cached: true })

    const fitted = fitOffers(offers)
    const missing = [
      fitted.cut > 0 && `Pri ponudbah z "message_truncated": true (${fitted.cut}) konec sporočila manjka. Ne trdi, da nečesa ne navajajo, in to zapiši v redFlags.`,
      fitted.omitted > 0 && `Manjka ${fitted.omitted} ponudb. Primerjava ni popolna; to zapiši v redFlags in ne trdi, da je katera najboljša od vseh.`,
    ].filter(Boolean)

    const prompt = withData(`Analiziraj ponudbe za stranko in vrni STROGO JSON v slovenščini:
{
  "comparisonTable": [{"offerId":"","price":"","materialIncluded":"","duration":""}],
  "highlights": {"bestValue":"","fastest":"","highestRated":""},
  "redFlags": ["..."]
}
V comparisonTable navedi ${fitted.offers.length > TABLE_MAX ? `${TABLE_MAX} najprimernejših ponudb` : 'vsako ponudbo'} z njenim id.
${missing.join('\n')}`.trim(), asData('ponudbe', fitted.offers, OFFERS_MAX))

    const ai = await executeAgent({
      userId: secCtx.userId,
      agentType: 'support_agent',
      userMessage: prompt,
      useRAG: false,
      useTools: false,
    })

    const parsed = parseAnalysis(offersAnalysisSchema, ai.response)
    if (!parsed) {
      // Not cached, so the next try asks the model again
      return NextResponse.json({ success: false, error: 'Analiza ni uspela. Poskusite znova.' }, { status: 502 })
    }
    // Written here and not left to the model: an incomplete comparison must never look complete
    parsed.redFlags = [...new Set([...comparisonWarnings(fitted, parsed.comparisonTable), ...parsed.redFlags])]

    await executeRedisOperation(
      (redis) => redis.set(cacheKey, JSON.stringify(parsed), { ex: 60 * 30 }),
      null,
      'offers-analysis:set'
    )

    return NextResponse.json({ success: true, data: parsed, cached: false })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[analyze-offers] error:', error)
    return NextResponse.json({ success: false, error: 'Napaka pri AI analizi ponudb.' }, { status: 500 })
  }
}
