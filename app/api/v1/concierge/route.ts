import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { mapLegacyAgentType } from '@/lib/agents/ai-router'
import { buildCacheKey, getCachedResponse, setCachedResponse } from '@/lib/ai-cache'
import { isAIAvailable } from '@/lib/ai/ai-guard'
import { detectLanguage } from '@/lib/ai/concierge-language'
import { determineRouting } from '@/lib/ai/concierge-routing'
import { CLAUDE_HAIKU, CLAUDE_SONNET } from '@/lib/ai/models'
import { AgentAccessError, assertAgentAllowed, QuotaExceededError } from '@/lib/ai/orchestrator'
import { getAnthropicClient } from '@/lib/ai/provider-pool'
import {
  ConciergeReplySchema,
  generateStructured,
  maxStructuredCost,
  type ConciergeReply,
} from '@/lib/ai/structured-output'
import { fail, ok } from '@/lib/api/response'
import { conciergeBodySchema } from '@/lib/api/schemas/v1'
import {
  buildConciergePrompt,
  conciergeOutputSchema,
  DAILY_LIMIT_REPLY,
  FALLBACK_REPLY,
  fixedAnswer,
  parseConciergeOutput,
  TOO_FAST_REPLY,
  type ConciergeAnswer,
} from '@/lib/concierge/reply'
import { Logger } from '@/lib/logger/logger'
import {
  checkAIRateLimit,
  reserveGuestBudget,
  secondsToUtcMidnight,
  settleGuestBudget,
  withinGuestDailyLimit,
} from '@/lib/rate-limit/limiters'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 60

const logger = new Logger('api/v1/concierge')

// Signed-in questions count towards the daily quota of this agent.
const QUOTA_AGENT = 'work_description'

const cachedAnswerSchema = ConciergeReplySchema.pick({ reply: true, actions: true })

async function readCache(key: string): Promise<ConciergeAnswer | null> {
  // Redis may return the stored JSON already parsed.
  const stored: unknown = await getCachedResponse(key)
  if (!stored) return null
  try {
    return cachedAnswerSchema.parse(typeof stored === 'string' ? JSON.parse(stored) : stored)
  } catch {
    return null
  }
}

/** Counts towards the daily quota, which is read from this table. */
async function logUsage(userId: string, tokensIn: number, tokensOut: number, costUsd: number, durationMs: number) {
  const { error } = await supabaseAdmin.from('ai_usage_logs').insert({
    user_id: userId,
    agent_type: mapLegacyAgentType(QUOTA_AGENT),
    tokens_input: tokensIn,
    tokens_output: tokensOut,
    cost_usd: costUsd,
    model_used: CLAUDE_SONNET,
    response_time_ms: durationMs,
  })
  if (error) console.error('[api/v1/concierge] Usage was not logged:', error.message)
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now()
  const requestId = randomUUID()

  try {
    const body = conciergeBodySchema.safeParse(await req.json().catch(() => null))
    if (!body.success) {
      return fail('VALIDATION_ERROR', body.error.issues[0]?.message ?? 'Neveljaven zahtevek')
    }
    const { message } = body.data
    const language = detectLanguage(message, body.data.language)
    const { intent } = determineRouting(message, false)

    // The session alone says who is asking. A user id in the body is ignored.
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    const model = user ? CLAUDE_SONNET : CLAUDE_HAIKU

    const usage = { tokens_in: 0, tokens_out: 0, cost_usd: 0 }
    const toReply = (answer: ConciergeAnswer, outcome: { cached?: boolean; fallback?: boolean; limit?: string } = {}): ConciergeReply => {
      const cached = outcome.cached ?? false
      logger.info('concierge_reply', {
        request_id: requestId,
        model,
        intent,
        language,
        ...usage,
        cached,
        fallback_used: outcome.fallback ?? false,
        ...(outcome.limit ? { limit: outcome.limit } : {}),
        signed_in: Boolean(user),
        duration_ms: Date.now() - startedAt,
      })
      return { ...answer, canSubmitInquiry: true, meta: { cached, request_id: requestId } }
    }
    const fallback = () => ok(toReply(fixedAnswer(FALLBACK_REPLY, language), { fallback: true }))
    const limited = (texts: typeof DAILY_LIMIT_REPLY, limit: string, retryAfter: number | string) =>
      NextResponse.json(
        {
          ok: false as const,
          error: { code: 'RATE_LIMITED', message: texts[language] },
          data: toReply(fixedAnswer(texts, language), { limit }),
        },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      )

    const tooFast = await checkAIRateLimit(req, user?.id)
    if (tooFast) return limited(TOO_FAST_REPLY, 'minute', tooFast.headers.get('Retry-After') ?? 60)

    // Guests share answers: the reply depends only on the text and the language.
    const cacheKey = buildCacheKey(`concierge-v1:${user?.id ?? 'guest'}:${language}:${message}`)
    const cached = await readCache(cacheKey)
    if (cached) return ok(toReply(cached, { cached: true }))

    if (user) {
      try {
        await assertAgentAllowed(user.id, QUOTA_AGENT)
      } catch (error) {
        if (error instanceof QuotaExceededError) return limited(DAILY_LIMIT_REPLY, 'user_daily', secondsToUtcMidnight())
        if (error instanceof AgentAccessError) return fail('FORBIDDEN', 'Vaš paket ne vključuje AI pomočnika.', 403)
        throw error
      }
    } else if (!(await withinGuestDailyLimit(req))) {
      return limited(DAILY_LIMIT_REPLY, 'guest_daily', secondsToUtcMidnight())
    }

    if (!isAIAvailable() || !process.env.ANTHROPIC_API_KEY) return fallback()

    const request = {
      model,
      system: buildConciergePrompt(language),
      message,
      schema: conciergeOutputSchema,
      parse: (output: unknown) => parseConciergeOutput(output, language),
      replyTokens: 1000,
    } as const

    const maxCostUsd = maxStructuredCost(request)
    if (!user) {
      const budget = await reserveGuestBudget({ requestId, maxCostUsd, model, intent })
      if (budget === 'exhausted') return limited(DAILY_LIMIT_REPLY, 'guest_budget', secondsToUtcMidnight())
      if (budget === 'unavailable') return fallback()
    }

    let costUsd = maxCostUsd
    let answer: ConciergeAnswer | null = null
    try {
      const result = await generateStructured(getAnthropicClient(), request)
      costUsd = result.costUsd
      answer = result.data
      Object.assign(usage, { tokens_in: result.tokensIn, tokens_out: result.tokensOut, cost_usd: costUsd })
    } finally {
      if (!user) await settleGuestBudget(requestId, costUsd)
    }
    if (user && usage.tokens_in > 0) {
      await logUsage(user.id, usage.tokens_in, usage.tokens_out, costUsd, Date.now() - startedAt)
    }

    if (!answer) return fallback()
    await setCachedResponse(cacheKey, JSON.stringify(answer))
    return ok(toReply(answer))
  } catch (error) {
    console.error('[api/v1/concierge] Failed:', requestId, error instanceof Error ? error.message : error)
    return fail('INTERNAL_ERROR', 'Prišlo je do napake. Poskusite znova.', 500)
  }
}
