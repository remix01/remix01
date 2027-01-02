import { paidBy } from '@/lib/ai/budget'
import { CLAUDE_SONNET, claudeParams } from '@/lib/ai/models'
import { NextRequest, NextResponse } from 'next/server'
import { claimAgentCall } from '@/lib/ai/orchestrator'
import { calculateCost } from '@/lib/ai/providers'
import { servedModel } from '@/lib/llm/router'
import { mapLegacyAgentType } from '@/lib/agents/ai-router'
import { logAgentUsage } from '@/lib/agents/usage-logging'
import { aiLimitResponse, isAIQuotaGuardOn, noClaim } from '@/lib/rate-limit/ai-quota'
import Anthropic from '@anthropic-ai/sdk'
import { validateAIRequest } from '@/lib/ai/ai-security-middleware'
import { validateAgentOutput, VideoDiagnosisSchema, buildStructuredOutputInstruction } from '@/lib/ai/structured-output'
import { getAnthropicClient } from '@/lib/ai/provider-pool'

// Supported image media types for Claude Vision
const SUPPORTED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
type SupportedMediaType = typeof SUPPORTED_TYPES[number]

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
    const security = await validateAIRequest(req, { agentType: 'video_diagnosis' })
    if ('error' in security) return security.error

    if (!process.env.ANTHROPIC_API_KEY) {
      return fail('Agent ni konfiguriran.', 503, 'AGENT_NOT_CONFIGURED')
    }

    const formData = await req.formData()
    const file = formData.get('file') as File | null
    const additionalContext = (formData.get('context') as string) || ''

    if (!file) {
      return fail('Datoteka je obvezna.', 400, 'VALIDATION_ERROR')
    }

    // Validate file type
    const mediaType = file.type as SupportedMediaType
    if (!SUPPORTED_TYPES.includes(mediaType)) {
      return fail(
        'Podprti formati: JPEG, PNG, GIF, WebP. Za video prosimo zajemite posnetek zaslona.',
        400,
        'VALIDATION_ERROR'
      )
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      return fail('Datoteka je prevelika. Maksimalna velikost je 5MB.', 400, 'VALIDATION_ERROR')
    }

    const arrayBuffer = await file.arrayBuffer()
    const base64Data = Buffer.from(arrayBuffer).toString('base64')

    const structuredInstruction = buildStructuredOutputInstruction('video_diagnosis')
    const systemPrompt = `Si LiftGO video diagnozni asistent za Slovenijo.
Analiziraš fotografije okvar, poškodb in gradbenih problemov.
Na podlagi slike pripravi začetno oceno za mojstra in naročnika.
Vedno odgovarjaš v slovenščini.
Bodi konservativen — ne diagnoziraj brez zadostnih informacij.${structuredInstruction}`

    const userPrompt = additionalContext
      ? `Dodatni kontekst od naročnika: ${additionalContext}\n\nAnaliziraj priloženo sliko.`
      : 'Analiziraj priloženo sliko problema.'

    const claim = isAIQuotaGuardOn() ? await claimAgentCall(security.context.userId, 'video_diagnosis') : noClaim()
    const response = await claim.spend(() => paidBy({ userId: security.context.userId }, getAnthropicClient()).messages.create({
      ...claudeParams(CLAUDE_SONNET, 800),
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType,
                data: base64Data,
              },
            },
            {
              type: 'text',
              text: `${userPrompt}

Vrni JSON z naslednjo strukturo:
{
  "problemDescription": "opis vidnega problema",
  "severity": "nizka|srednja|visoka",
  "suggestedCategories": ["kategorija1", "kategorija2"],
  "recommendedExperts": ["vrsta strokovnjaka"],
  "urgency": "normalno|kmalu|nujno",
  "descriptionForMaster": "opis za mojstra (tehničen)",
  "descriptionForCustomer": "opis za naročnika (razumljiv)",
  "suggestedTitle": "predlagani naslov povpraševanja",
  "warnings": ["opozorilo če obstaja"],
  "additionalPhotosNeeded": ["kaj bi pomagalo videti"],
  "canDiagnose": true
}
Če slike ni mogoče diagnosticirati, vrni canDiagnose: false in razloži zakaj.`,
            },
          ],
        },
      ],
    }))

    if (isAIQuotaGuardOn()) {
      // claimAgentCall counts these rows when Redis has lost its data
      const { input_tokens: tokensInput, output_tokens: tokensOutput } = response.usage
      const model = servedModel(response, CLAUDE_SONNET)
      await logAgentUsage({
        userId: security.context.userId,
        modelUsed: model,
        tokensInput,
        tokensOutput,
        costUsd: calculateCost(model === CLAUDE_SONNET ? 'anthropic' : 'openai', model, tokensInput, tokensOutput),
        responseCached: false,
        agentType: mapLegacyAgentType('video_diagnosis'),
      })
    }

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => (b as any).text)
      .join('')

    const validated = validateAgentOutput(VideoDiagnosisSchema, text)
    const diagnosis = validated.success
      ? validated.data
      : {
          canDiagnose: false,
          problemDescription: 'Ni bilo mogoče analizirati slike.',
          severity: 'srednja' as const,
          suggestedCategories: [],
          recommendedExperts: [],
          urgency: 'normalno' as const,
          descriptionForMaster: '',
          descriptionForCustomer: text.slice(0, 300),
          suggestedTitle: '',
          warnings: [validated.error],
          additionalPhotosNeeded: [],
          _validationError: validated.error,
        }

    return success({ diagnosis })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[agent/video-diagnosis] error:', error)
    if (error instanceof Anthropic.APIError) {
      return fail(`AI napaka: ${error.message}`, error.status, 'AI_API_ERROR')
    }
    return fail('Napaka pri analizi slike.', 500, 'INTERNAL_ERROR')
  }
}
