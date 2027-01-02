import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { executeAgent } from '@/lib/ai/orchestrator'
import { executeRedisOperation } from '@/lib/cache/redis-client'
import { inquiryAnalysisSchema, parseAnalysis } from '@/lib/ai/analysis-output'
import { createClient } from '@/lib/supabase/server'
import { validateAIRequest } from '@/lib/ai/ai-security-middleware'
import { asData, withData } from '@/lib/ai/untrusted'

// Redis returns stored JSON already parsed, the model returns text.
function safeJsonParse<T>(value: unknown, fallback: T): T {
  if (value && typeof value === 'object') return value as T
  try {
    return JSON.parse(String(value)) as T
  } catch {
    return fallback
  }
}

export async function POST(req: NextRequest) {
  try {
    const security = await validateAIRequest(req, { agentType: 'support_agent' })
    if ('error' in security) return security.error
    const { context: secCtx } = security

    const body = await req.json()
    const inquiryId = body?.inquiryId as string | undefined
    if (!inquiryId) {
      return NextResponse.json({ success: false, error: 'inquiryId is required' }, { status: 400 })
    }

    // Read with the user's own rights (RLS). The analysis is cached for everyone who
    // may see the request, so its text must come from the database, not the browser.
    const supabase = await createClient()
    const { data: inquiry, error: inquiryError } = await supabase
      .from('povprasevanja')
      .select('title, description, location_city, urgency')
      .eq('id', inquiryId)
      .maybeSingle()
    if (inquiryError || !inquiry) {
      return NextResponse.json({ success: false, error: 'Povpraševanje ni bilo najdeno.' }, { status: 404 })
    }

    // v2: entries written before the access check may hold text from the browser.
    const cacheKey = `ai:inquiry-analysis:v2:${inquiryId}`
    const cached = await executeRedisOperation<unknown>(
      (redis) => redis.get(cacheKey),
      null,
      'inquiry-analysis:get'
    )

    if (cached) return NextResponse.json({ success: true, data: safeJsonParse(cached, {}) })

    const prompt = withData(`Analiziraj to povpraševanje in vrni STROGO JSON brez dodatnega besedila.

Vrni JSON oblike:
{
  "summary": ["...", "..."],
  "estimatedMaterials": ["...", "..."],
  "estimatedDuration": "...",
  "redFlags": ["...", "..."]
}`, asData('povpraševanje', {
      naslov: inquiry.title,
      lokacija: inquiry.location_city,
      nujnost: inquiry.urgency,
      opis: inquiry.description,
    }, 12000))

    const ai = await executeAgent({
      userId: secCtx.userId,
      agentType: 'support_agent',
      userMessage: prompt,
      useRAG: false,
      useTools: false,
    })

    const parsed = parseAnalysis(inquiryAnalysisSchema, ai.response)
    if (!parsed) {
      // Not cached, so the next try asks the model again
      return NextResponse.json({
        success: true,
        data: { summary: [], estimatedMaterials: [], estimatedDuration: 'Ni ocene', redFlags: [] },
      })
    }

    await executeRedisOperation(
      (redis) => redis.set(cacheKey, JSON.stringify(parsed), { ex: 60 * 60 * 6 }),
      null,
      'inquiry-analysis:set'
    )

    return NextResponse.json({ success: true, data: parsed })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[analyze-inquiry] error:', error)
    return NextResponse.json({ success: false, error: 'Napaka pri AI analizi' }, { status: 500 })
  }
}
