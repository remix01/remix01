import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { createClient } from '@/lib/supabase/server'
import { checkAIRateLimit, claimEndpointCall } from '@/lib/rate-limit/limiters'
import { getAnthropicClient } from '@/lib/ai/provider-pool'
import { DATA_NOTICE, asData, withData } from '@/lib/ai/untrusted'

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

    const { keywords, category, existingDescription } = await req.json()
    if (typeof keywords !== 'string' || !keywords.trim()) {
      return fail('Ključne besede so obvezne.', 400, 'VALIDATION_ERROR')
    }

    const systemPrompt = `Si LiftGO asistent za pomoč pri opisovanju del v Sloveniji.
Pomagaš naročniku napisati jasno in popolno povpraševanje za mojstra.
Vedno odgovarjaš v slovenščini.
Tvoja naloga: na podlagi ključnih besed in kategorije pripravi:
1. Tri različice opisa: kratek (1-2 stavka), podroben (3-5 stavkov), tehničen (s tehničnimi detajli)
2. 2-3 dodatna vprašanja, ki bi razjasnila nejasnosti
Odgovori SAMO v JSON formatu brez markdown blokov.
${DATA_NOTICE}`

    const userPrompt = `Pripravi JSON z naslednjo strukturo:
{
  "variants": {
    "kratek": "kratek opis",
    "podroben": "podroben opis",
    "tehnicen": "tehnični opis"
  },
  "questions": ["vprašanje 1", "vprašanje 2", "vprašanje 3"],
  "suggestedTitle": "predlagani naslov"
}`
    const jobData = asData('opis dela', {
      kategorija: category || 'splošno',
      kljucne_besede: keywords,
      obstojeci_opis: existingDescription || undefined,
    }, 8000)

    const claim = await claimEndpointCall(user.id, 'task-description')
    const response = await claim.spend(() => getAnthropicClient().messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 800,
      system: systemPrompt,
      messages: [{ role: 'user', content: withData(userPrompt, jobData) }],
    }))

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => (b as any).text)
      .join('')

    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      // Fallback if JSON parsing fails
      return success({
        variants: {
          kratek: text.slice(0, 200),
          podroben: text,
          tehnicen: text,
        },
        questions: [],
        suggestedTitle: keywords,
      })
    }

    return success(parsed)
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[agent/task-description] error:', error)
    return fail('Napaka pri generiranju opisa.', 500, 'INTERNAL_ERROR')
  }
}
