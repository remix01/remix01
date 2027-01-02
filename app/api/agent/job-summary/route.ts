import { paidBy } from '@/lib/ai/budget'
import { NextRequest, NextResponse } from 'next/server'
import { DATA_NOTICE, asData, withData } from '@/lib/ai/untrusted'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { estimateCost } from '@/lib/model-router'
import { servedModel } from '@/lib/llm/router'
import { getAgentDefinition } from '@/lib/agents/ai-definitions'
import type { AIAgentType } from '@/lib/agents/ai-router'
import { loadAiUsageProfile, normalizeDailyUsageWindow, evaluateAgentTierAccess, claimDailyMessage } from '@/lib/agents/route-access-policy'
import { getRequestAccess } from '@/lib/ai/request-access'
import { logAgentUsage, recordAgentCost } from '@/lib/agents/usage-logging'
import { checkAIRateLimit } from '@/lib/rate-limit/limiters'
import { validateAgentOutput, JobSummarySchema, buildStructuredOutputInstruction } from '@/lib/ai/structured-output'

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Nepooblaščen dostop.' }, { status: 401 })

    const rateLimitResponse = await checkAIRateLimit(req, user.id)
    if (rateLimitResponse) return rateLimitResponse

    const { povprasevanje_id, ponudba_id, work_notes, materials_used } = await req.json()
    if (!povprasevanje_id) return NextResponse.json({ error: 'povprasevanje_id je obvezen.' }, { status: 400 })

    const { data: obrtnik } = await supabaseAdmin
      .from('obrtnik_profiles')
      .select('id, business_name, subscription_tier')
      .eq('id', user.id).maybeSingle()
    if (!obrtnik) return NextResponse.json({ error: 'Profil obrtnika ni najden.' }, { status: 404 })

    const tier = obrtnik.subscription_tier ?? 'start'
    const access = evaluateAgentTierAccess('job_summary' as AIAgentType, tier)
    if (!access.allowed) {
      return NextResponse.json({ error: 'Poročila so na voljo samo za PRO obrtnike.', upgrade_required: true, upgrade_url: '/obrtnik/narocnine' }, { status: 403 })
    }
    const dailyLimit = access.dailyLimit
    const profile = await loadAiUsageProfile(user.id)
    const effectiveUsed = await normalizeDailyUsageWindow(user.id, profile)
    if (effectiveUsed >= dailyLimit) {
      return NextResponse.json({ error: `Dnevni limit dosežen (${dailyLimit}).`, limit_reached: true }, { status: 429 })
    }

    if ((await getRequestAccess(user.id, povprasevanje_id)) !== 'craftsman') {
      return NextResponse.json({ error: 'Povpraševanje ni najdeno.' }, { status: 404 })
    }

    const { data: pov } = await supabaseAdmin
      .from('povprasevanja')
      .select('id, title, description, location_city')
      .eq('id', povprasevanje_id).maybeSingle()

    const ponudba = ponudba_id
      ? (await supabaseAdmin
          .from('ponudbe')
          .select('id, price_estimate, price_type, estimated_duration, accepted_at')
          .eq('id', ponudba_id).eq('obrtnik_id', obrtnik.id).maybeSingle()).data ?? null
      : null

    const agentDef = await getAgentDefinition('job_summary')
    const context = {
      obrtnik: { business_name: obrtnik.business_name },
      povprasevanje: pov,
      ponudba,
      work_notes,
      materials_used,
      date: new Date().toLocaleDateString('sl-SI'),
    }
    const structuredInstruction = buildStructuredOutputInstruction('job_summary')
    const systemPrompt = `${agentDef.system_prompt}\n\n${DATA_NOTICE}${structuredInstruction}`

    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! })
    const claim = await claimDailyMessage(user.id, profile, effectiveUsed, dailyLimit)
    if (!claim.allowed) {
      return NextResponse.json({ error: `Dnevni limit dosežen (${dailyLimit}).`, limit_reached: true }, { status: 429 })
    }
    const response = await claim.spend(() => paidBy({ userId: user.id }, client).messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 700,
      system: systemPrompt,
      messages: [{ role: 'user', content: withData('Generiraj zaključno poročilo za to delo.', asData('opravljeno delo', context, 12000)) }],
    }))

    const rawText = response.content.filter(b => b.type === 'text').map(b => (b as any).text).join('')
    const inputTokens = response.usage.input_tokens
    const outputTokens = response.usage.output_tokens
    const model = servedModel(response, 'claude-haiku-4-5-20251001')
    const costUsd = estimateCost(model, inputTokens, outputTokens)

    const validated = validateAgentOutput(JobSummarySchema, rawText)
    const reportText = validated.success ? validated.data.summary : rawText
    const reportData = validated.success ? validated.data : context

    const { data: report } = await supabaseAdmin
      .from('agent_job_reports')
      .insert({
        obrtnik_id: obrtnik.id,
        povprasevanje_id,
        ponudba_id: ponudba?.id ?? null,
        report_text: reportText,
        report_data: reportData,
        sent_to_customer: false,
      })
      .select('id').single()

    await recordAgentCost(user.id, 'job_summary', inputTokens, outputTokens, costUsd)
    await logAgentUsage({
      userId: user.id,
      modelUsed: model.startsWith('claude') ? 'haiku-4' : model,
      tokensInput: inputTokens,
      tokensOutput: outputTokens,
      costUsd,
      responseCached: false,
      agentType: 'job_summary',
      userMessage: `report for: ${pov?.title?.slice(0,100)}` ,
    }).catch(() => {})

    return NextResponse.json({
      report_text: reportText,
      report_id: report?.id,
      structured: validated.success ? validated.data : null,
      usage: { used: claim.used, limit: dailyLimit },
    })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[agent/job-summary] POST:', error)
    return NextResponse.json({ error: 'Napaka pri generiranju poročila.' }, { status: 500 })
  }
}
