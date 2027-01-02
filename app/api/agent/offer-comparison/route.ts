import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { checkAIRateLimit, claimEndpointCall } from '@/lib/rate-limit/limiters'
import { DATA_NOTICE, asData, clip, withData } from '@/lib/ai/untrusted'
import { comparisonWarnings, fitOffers, missingNotice } from '@/lib/ai/offers-prompt'
import { buildRAGContext, formatRAGContextForPrompt } from '@/lib/ai/rag'
import { validateAgentOutput, OfferComparisonSchema, buildStructuredOutputInstruction } from '@/lib/ai/structured-output'
import { getAnthropicClient } from '@/lib/ai/provider-pool'

const OFFERS_ROOM = 20_000
const BUSINESS_NAME_MAX = 100

function success(payload: Record<string, unknown>) {
  return NextResponse.json({ ok: true, data: payload, ...payload })
}

function fail(message: string, status: number, code: string, details?: Record<string, unknown>) {
  return NextResponse.json(
    {
      ok: false,
      error: message,
      canonical_error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
    { status }
  )
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return fail('Nepooblaščen dostop.', 401, 'UNAUTHORIZED')

    const rateLimitResponse = await checkAIRateLimit(req, user.id)
    if (rateLimitResponse) return rateLimitResponse

    if (!process.env.ANTHROPIC_API_KEY) {
      return fail('Agent ni konfiguriran.', 503, 'AGENT_NOT_CONFIGURED')
    }

    const { povprasevanjeId } = await req.json()
    if (!povprasevanjeId) {
      return fail('ID povpraševanja je obvezen.', 400, 'VALIDATION_ERROR')
    }

    // Verify ownership
    const { data: povprasevanje } = await supabaseAdmin
      .from('povprasevanja')
      .select('id, narocnik_id, title')
      .eq('id', povprasevanjeId)
      .single()

    if (!povprasevanje || povprasevanje.narocnik_id !== user.id) {
      return fail('Ni dovoljenja.', 403, 'FORBIDDEN')
    }

    // Load ponudbe with obrtnik info
    const { data: ponudbe } = await supabaseAdmin
      .from('ponudbe')
      .select(`
        id,
        message,
        price_estimate,
        price_type,
        available_date,
        status,
        created_at,
        obrtnik:obrtnik_profiles(
          business_name,
          avg_rating,
          total_reviews,
          is_verified,
          response_time_hours
        )
      `)
      .eq('povprasevanje_id', povprasevanjeId)
      .eq('status', 'poslana')
      .order('id')

    if (!ponudbe || ponudbe.length < 2) {
      return fail('Za primerjavo potrebujete vsaj 2 ponudbi.', 400, 'VALIDATION_ERROR')
    }

    // The craftsmen wrote the names and messages: each has its own limit, so none can push out another offer
    const fitted = fitOffers(ponudbe.map((p) => {
      const o = p.obrtnik as any
      return {
        id: p.id,
        mojster: clip(o?.business_name || 'Neznan', BUSINESS_NAME_MAX),
        ocena: `${o?.avg_rating?.toFixed(1) || 'N/A'}/5 (${o?.total_reviews || 0} ocen)`,
        verificiran: o?.is_verified ? 'Da' : 'Ne',
        odzivni_cas: o?.response_time_hours ? `${o.response_time_hours}h` : 'N/A',
        cena: p.price_estimate ? `${p.price_estimate} EUR` : 'Po dogovoru',
        vrsta_cene: p.price_type === 'fiksna' ? 'fiksna' : p.price_type === 'ocena' ? 'ocena' : 'po ogledu',
        razpolozljivost: p.available_date ? new Date(p.available_date).toLocaleDateString('sl-SI') : 'Ni navedena',
        message: p.message || 'Ni sporočila',
      }
    }), OFFERS_ROOM)

    // Before the search, because that can already pay for an embedding
    const claim = await claimEndpointCall(user.id, 'offer-comparison')

    let ragSection = ''
    let embeddingPaid = false
    try {
      const ragContext = await buildRAGContext(povprasevanje.title || '', {
        userId: user.id,
        includeTasks: true,
        includeObrtniki: true,
        includeOffers: true,
        taskId: povprasevanjeId,
        maxPerSource: 3,
        onSpend: () => { embeddingPaid = true },
      })
      ragSection = formatRAGContextForPrompt(ragContext)
    } catch {
      // RAG is optional enrichment — continue without it
    }

    const structuredInstruction = buildStructuredOutputInstruction('offer_comparison')
    const systemPrompt = `Si LiftGO asistent za primerjavo ponudb v Sloveniji.
Analiziraš ponudbe mojstrov in pomagaš stranki izbrati najboljšo.
Vedno odgovarjaš v slovenščini.
${DATA_NOTICE}${structuredInstruction}`

    const userPrompt = `${withData('Analiziraj zgornje ponudbe za to povpraševanje.', ragSection, asData('povpraševanje', povprasevanje.title, 500), asData('ponudbe', fitted.offers, OFFERS_ROOM))}

Pripravi JSON z naslednjo strukturo:
{
  "summary": "kratka analiza (2-3 stavki)",
  "recommendation": "ID priporočene ponudbe in razlog",
  "warnings": ["opozorilo 1", "opozorilo 2"],
  "comparison": [
    {
      "ponudbaId": "id",
      "businessName": "ime",
      "strengths": ["prednost 1", "prednost 2"],
      "weaknesses": ["slabost 1"],
      "valueScore": 7,
      "comment": "kratki komentar"
    }
  ],
  "avgPrice": 100,
  "priceRange": "80-150 EUR"
}
${missingNotice(fitted, 'warnings')}`.trim()

    const ask = () => getAnthropicClient().messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    })
    // The place is given back only if nothing was paid.
    const response = await (embeddingPaid ? ask() : claim.spend(ask))

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => (b as any).text)
      .join('')

    const validated = validateAgentOutput(OfferComparisonSchema, text)
    const analysis = validated.success
      ? validated.data
      : { summary: text, warnings: [], comparison: [], recommendation: '', _validationError: validated.error }
    // Written here and not left to the model: an incomplete comparison must never look complete
    analysis.warnings = [
      ...comparisonWarnings(fitted, analysis.comparison.map(({ ponudbaId }) => ({ offerId: ponudbaId }))),
      ...analysis.warnings,
    ]

    return success({ analysis, ponudbe })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[agent/offer-comparison] error:', error)
    return fail('Napaka pri primerjavi ponudb.', 500, 'INTERNAL_ERROR')
  }
}
