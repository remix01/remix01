import { maxCostUsd, withBudget } from '@/lib/ai/budget'
import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { z } from 'zod'
import { OPENAI_MODEL } from '@/lib/ai/models'
import { featureDisabled, isAdvancedAIOn } from '@/lib/ai/advanced-flags'
import { runLangGraphChat } from '@/lib/ai/langgraph'
import { getLangSmithStatus } from '@/lib/ai/langsmith'
import { getAICapabilityStatus, hasMinimumAIStackReady } from '@/lib/ai/capabilities'
import { validateAIRequest } from '@/lib/ai/ai-security-middleware'
import { withinDailyAILimit } from '@/lib/rate-limit/limiters'
import { safeLogAgentUsage } from '@/lib/agents/usage-logging'

// A request for a retired model gets the default one
const ALLOWED_MODELS = [OPENAI_MODEL] as const
const DEFAULT_MODEL = OPENAI_MODEL

const requestSchema = z.object({
  prompt: z.string().min(1, 'Prompt is required').max(8000),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
})

function resolveModel(requested?: string): string {
  if (!requested) return DEFAULT_MODEL
  if ((ALLOWED_MODELS as readonly string[]).includes(requested)) return requested
  return DEFAULT_MODEL
}

export async function POST(request: NextRequest) {
  try {
    const security = await validateAIRequest(request)
    if ('error' in security) return security.error
    if (!isAdvancedAIOn('AI_LANGCHAIN_ENABLED')) return featureDisabled()
    const { context: secCtx } = security

    const body = await request.json()
    const parsed = requestSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'Invalid request body',
          issues: parsed.error.issues,
        },
        { status: 400 }
      )
    }

    if (!(await withinDailyAILimit(secCtx.userId, 'langchain'))) {
      return NextResponse.json({ error: 'Dnevna omejitev je dosežena. Poskusite jutri.' }, { status: 429 })
    }

    const resolvedModel = resolveModel(parsed.data.model)

    const startTime = Date.now()
    // LangChain gives no token counts, so the cost is the most that the prompt and the answer can cost.
    const result = await withBudget(
      { userId: secCtx.userId },
      { model: resolvedModel, maxCostUsd: maxCostUsd(resolvedModel, parsed.data.prompt, 1200) },
      () => runLangGraphChat({ ...parsed.data, model: resolvedModel }),
      ({ output }) => maxCostUsd(resolvedModel, parsed.data.prompt, Math.min(1200, Buffer.byteLength(output)))
    )
    const responseTimeMs = Date.now() - startTime

    // TODO: LangChain ChatOpenAI does not expose token usage in response metadata.
    // To capture real values, the LangGraph integration needs to return
    // `response.usage_metadata` from the ChatOpenAI response object.
    safeLogAgentUsage({
      userId: secCtx.userId,
      modelUsed: resolvedModel,
      tokensInput: 0,
      tokensOutput: 0,
      costUsd: 0,
      responseCached: false,
      agentType: 'langgraph',
      userMessage: parsed.data.prompt,
      responseTimeMs,
      messagePreviewLimit: 500,
      endpoint: 'ai/langchain',
    })

    return NextResponse.json({
      success: true,
      output: result.output,
      tracing: result.tracing,
      orchestration: 'langgraph',
    })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    const message = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

/** Shows how the AI stack is configured, so nothing is told while the feature is off */
export async function GET() {
  if (!isAdvancedAIOn('AI_LANGCHAIN_ENABLED')) return featureDisabled()
  return NextResponse.json({
    status: 'ok',
    service: 'ai-langchain',
    orchestration: 'langgraph',
    tracing: getLangSmithStatus(),
    capabilities: getAICapabilityStatus(),
    minimumReady: hasMinimumAIStackReady(),
  })
}
