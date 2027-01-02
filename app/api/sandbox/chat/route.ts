import { budgetMode, costUsd, maxCostUsd, reserveBudget, type Reservation } from '@/lib/ai/budget'
import { CLAUDE_SONNET, OPENAI_MODEL } from '@/lib/ai/models'
import { anthropic } from '@ai-sdk/anthropic'
import { openai } from '@ai-sdk/openai'
import { streamText, type LanguageModel } from 'ai'
import { NextRequest, NextResponse } from 'next/server'
import { featureDisabled, isAdvancedAIOn } from '@/lib/ai/advanced-flags'
import { validateAIRequest } from '@/lib/ai/ai-security-middleware'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import { withinDailyAILimit } from '@/lib/rate-limit/limiters'

const MAX_MESSAGES = 40
const MAX_INPUT_CHARS = 40_000

const modelMap = {
  // The keys are public request values; the models behind them are current
  'gpt-4o': openai(OPENAI_MODEL),
  'claude-3.5-sonnet': anthropic(CLAUDE_SONNET),
} as const

export async function POST(req: NextRequest) {
  const security = await validateAIRequest(req)
  if ('error' in security) return security.error
  if (!isAdvancedAIOn('AI_SANDBOX_ENABLED')) return featureDisabled()

  const { messages, model = 'gpt-4o' } = await req.json()
  if (!Array.isArray(messages)) {
    return NextResponse.json({ ok: false, error: 'Messages array is required.' }, { status: 400 })
  }

  if (messages.length > MAX_MESSAGES || JSON.stringify(messages).length > MAX_INPUT_CHARS) {
    return NextResponse.json({ ok: false, error: 'Pogovor je predolg. Začnite novega.' }, { status: 413 })
  }
  const modelId = model === 'claude-3.5-sonnet' ? CLAUDE_SONNET : OPENAI_MODEL
  let budget: Reservation
  try {
    if (!(await withinDailyAILimit(security.context.userId, 'sandbox-chat'))) {
      return NextResponse.json({ ok: false, error: 'Dnevna omejitev je dosežena. Poskusite jutri.' }, { status: 429 })
    }
    budget = await reserveBudget({ userId: security.context.userId }, { model: modelId, maxCostUsd: maxCostUsd(modelId, messages, 4096) })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    throw error
  }

  const selectedModel = (modelMap[model as keyof typeof modelMap] ?? modelMap['gpt-4o']) as unknown as LanguageModel

  const result = streamText({
    model: selectedModel,
    messages,
    maxOutputTokens: 4096,
    // With a budget one call is one attempt: a repeat after a lost answer would not be counted.
    ...(budgetMode() === 'off' ? {} : { maxRetries: 0 }),
    // A stream that is cut off, or that ends with an error or without a count, keeps the full reservation: its cost is not known.
    onFinish: async ({ finishReason, totalUsage: { inputTokens, outputTokens } }) => {
      if (finishReason === 'error' || inputTokens === undefined || outputTokens === undefined) return
      await budget.settle(costUsd(modelId, inputTokens, outputTokens))
    },
    system:
      'You are LiftGO AI Sandbox assistant. When generating code, always return a fenced code block as the first block and keep explanations brief.',
  })

  return result.toTextStreamResponse()
}
