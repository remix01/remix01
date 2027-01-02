import { paidBy } from '@/lib/ai/budget'
import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { estimateCost } from '@/lib/model-router'
import { servedModel } from '@/lib/llm/router'
import { getAgentDefinition } from '@/lib/agents/ai-definitions'
import { DATA_NOTICE, asData, withData } from '@/lib/ai/untrusted'
import { buildRAGContext, formatRAGContextForPrompt } from '@/lib/ai/rag'
import type { AIAgentType } from '@/lib/agents/ai-router'
import { loadAiUsageProfile, normalizeDailyUsageWindow, evaluateAgentTierAccess, claimDailyMessage } from '@/lib/agents/route-access-policy'
import { logAgentUsage, recordAgentCost } from '@/lib/agents/usage-logging'
import { checkAIRateLimit } from '@/lib/rate-limit/limiters'
import { validateAgentOutput, MaterialsListSchema, buildStructuredOutputInstruction } from '@/lib/ai/structured-output'
import { getRequestForCraftsman } from '@/lib/ai/request-access'

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Nepooblaščen dostop.' }, { status: 401 })

    const rateLimitResponse = await checkAIRateLimit(req, user.id)
    if (rateLimitResponse) return rateLimitResponse

    const { povprasevanje_id, work_description } = await req.json()
    if (!work_description?.trim()) return NextResponse.json({ error: 'Opis dela je obvezen.' }, { status: 400 })

    const { data: obrtnik } = await supabaseAdmin
      .from('obrtnik_profiles')
      .select('id, subscription_tier')
      .eq('id', user.id).maybeSingle()
    if (!obrtnik) return NextResponse.json({ error: 'Profil obrtnika ni najden.' }, { status: 404 })

    const tier = obrtnik.subscription_tier ?? 'start'
    const access = evaluateAgentTierAccess('materials_agent' as AIAgentType, tier)
    if (!access.allowed) {
      return NextResponse.json({ error: 'Materiali so samo za PRO obrtnike.', upgrade_required: true, upgrade_url: '/cenik' }, { status: 403 })
    }

    // The request is optional; a given one must be open to this craftsman
    if (povprasevanje_id && !(await getRequestForCraftsman(supabase, user.id, povprasevanje_id))) {
      return NextResponse.json({ error: 'Povpraševanje ni najdeno.' }, { status: 404 })
    }

    const dailyLimit = access.dailyLimit
    const profile = await loadAiUsageProfile(user.id)
    const effectiveUsed = await normalizeDailyUsageWindow(user.id, profile)
    if (effectiveUsed >= dailyLimit) {
      return NextResponse.json({ error: `Dnevni limit dosežen (${dailyLimit}).`, limit_reached: true }, { status: 429 })
    }

    const agentDef = await getAgentDefinition('materials_agent')

    // Before the search, because that can already pay for an embedding
    const claim = await claimDailyMessage(user.id, profile, effectiveUsed, dailyLimit)
    if (!claim.allowed) {
      return NextResponse.json({ error: `Dnevni limit dosežen (${dailyLimit}).`, limit_reached: true }, { status: 429 })
    }

    let ragSection = ''
    let embeddingPaid = false
    try {
      const ragContext = await buildRAGContext(work_description, {
        userId: user.id,
        includeTasks: true,
        // Offers on the request are the competitors' prices: never for a craftsman
        includeOffers: false,
        taskId: povprasevanje_id ?? undefined,
        maxPerSource: 3,
        onSpend: () => { embeddingPaid = true },
      })
      ragSection = formatRAGContextForPrompt(ragContext)
    } catch {
      // RAG is optional enrichment
    }

    const structuredInstruction = buildStructuredOutputInstruction('materials_agent')
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! })
    const ask = () => paidBy({ userId: user.id }, client).messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 800,
      system: `${agentDef.system_prompt}\n\n${DATA_NOTICE}${structuredInstruction}`,
      messages: [{ role: 'user', content: withData('Pripravi seznam materiala za to delo.', ragSection, asData('opis dela', work_description, 8000)) }],
    })
    // The place is given back only if nothing was paid.
    const response = await (embeddingPaid ? ask() : claim.spend(ask))

    const rawText = response.content.filter(b => b.type === 'text').map(b => (b as any).text).join('')
    const inputTokens = response.usage.input_tokens
    const outputTokens = response.usage.output_tokens
    const model = servedModel(response, 'claude-sonnet-4-6')
    const costUsd = estimateCost(model, inputTokens, outputTokens)

    const validated = validateAgentOutput(MaterialsListSchema, rawText)
    const parsed = validated.success
      ? validated.data
      : (() => {
          try { const m = rawText.match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : { material_list: [] } }
          catch { return { material_list: [] } }
        })()

    const { data: matList } = await supabaseAdmin
      .from('agent_material_lists')
      .insert({
        obrtnik_id: obrtnik.id,
        povprasevanje_id: povprasevanje_id ?? null,
        material_list: parsed.material_list ?? [],
        total_min_eur: parsed.skupaj_ocena_eur?.min ?? null,
        total_max_eur: parsed.skupaj_ocena_eur?.max ?? null,
        suppliers: parsed.dobavitelji ?? [],
        predracun_text: parsed.predracun_tekst ?? null,
      })
      .select('id').single()

    await recordAgentCost(user.id, 'materials_agent', inputTokens, outputTokens, costUsd)
    await logAgentUsage({
      userId: user.id,
      modelUsed: model.startsWith('claude') ? 'sonnet-4' : model,
      tokensInput: inputTokens,
      tokensOutput: outputTokens,
      costUsd,
      responseCached: false,
      agentType: 'materials_agent',
      userMessage: work_description,
      messagePreviewLimit: 200,
    }).catch((err: unknown) => { console.error('[agent/materials] usage log:', err) })

    return NextResponse.json({
      material_list: parsed.material_list ?? [],
      total_min_eur: parsed.skupaj_ocena_eur?.min,
      total_max_eur: parsed.skupaj_ocena_eur?.max,
      suppliers: parsed.dobavitelji ?? [],
      predracun_text: parsed.predracun_tekst,
      list_id: matList?.id,
      usage: { used: claim.used, limit: dailyLimit },
    })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[agent/materials] POST:', error)
    return NextResponse.json({ error: 'Napaka pri generiranju seznama materiala.' }, { status: 500 })
  }
}
