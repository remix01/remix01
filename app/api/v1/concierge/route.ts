import { budgetMode, reserveBudget, type Reservation } from '@/lib/ai/budget'
import { createHash, randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { mapLegacyAgentType } from '@/lib/agents/ai-router'
import { buildCacheKey, getCachedResponse, setCachedResponse } from '@/lib/ai-cache'
import { isAIAvailable } from '@/lib/ai/ai-guard'
import { detectLanguage } from '@/lib/ai/concierge-language'
import { determineRouting } from '@/lib/ai/concierge-routing'
import { CLAUDE_HAIKU, CLAUDE_SONNET } from '@/lib/ai/models'
import { AgentAccessError, assertAgentAllowed, claimAgentCall, QuotaExceededError } from '@/lib/ai/orchestrator'
import { isPaused, isRouterOn, reportOutcome } from '@/lib/llm/router'
import { getAnthropicClient } from '@/lib/ai/provider-pool'
import {
  ConciergeReplySchema,
  ConciergeSlotsSchema,
  generateStructured,
  maxStructuredCost,
  type ConciergeCard,
  type ConciergeReply,
  type ConciergeSlots,
} from '@/lib/ai/structured-output'
import { fail, ok } from '@/lib/api/response'
import { conciergeBodySchema } from '@/lib/api/schemas/v1'
import { buildCards } from '@/lib/concierge/cards'
import { isFlagOn } from '@/lib/concierge/flags'
import {
  buildConciergeInput,
  buildConciergePrompt,
  buildOutputSchema,
  composeAnswer,
  BUDGET_REPLY,
  DAILY_LIMIT_REPLY,
  FALLBACK_REPLY,
  fixedAnswer,
  mergeSlots,
  parseConciergeOutput,
  savedReply,
  TOO_FAST_REPLY,
  type ConciergeAnswer,
  type ModelAnswer,
} from '@/lib/concierge/reply'
import { loadSession, saveSession, setSessionCookie } from '@/lib/concierge/session'
import { parseSlot } from '@/lib/concierge/slots'
import { generateStructuredFromPool } from '@/lib/concierge/structured-pool'
import { logExplorationEvent } from '@/lib/concierge/trace'
import { logMatches } from '@/lib/concierge/worker'
import { getActiveCategoriesPublic } from '@/lib/dal/categories'
import { Logger } from '@/lib/logger/logger'
import { AIQuotaExhaustedError, AIQuotaUnavailableError, isAIQuotaGuardOn, nextUtcMonth, type AIClaim } from '@/lib/rate-limit/ai-quota'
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
// Leaves time to save the session after the last provider.
const POOL_DEADLINE_MS = 50_000

const logger = new Logger('api/v1/concierge')

// Signed-in questions count towards the daily quota of this agent.
const QUOTA_AGENT = 'work_description'

const cachedAnswerSchema = ConciergeReplySchema.pick({ reply: true, actions: true }).extend({
  topic: z.enum(['same_job', 'new_job', 'other']),
  slots: ConciergeSlotsSchema,
})

async function readCache(key: string): Promise<ModelAnswer | null> {
  // Redis may return the stored JSON already parsed.
  const stored: unknown = await getCachedResponse(key)
  if (!stored) return null
  try {
    return cachedAnswerSchema.parse(typeof stored === 'string' ? JSON.parse(stored) : stored)
  } catch {
    return null
  }
}

/** The same text can need another answer when other details are known. */
const slotsHash = (slots: ConciergeSlots) =>
  createHash('sha256').update(JSON.stringify(Object.entries(slots).sort())).digest('hex').slice(0, 16)

/** Counts towards the daily quota, which is read from this table. */
async function logUsage(userId: string, tokensIn: number, tokensOut: number, costUsd: number, durationMs: number, model: string) {
  const { error } = await supabaseAdmin.from('ai_usage_logs').insert({
    user_id: userId,
    agent_type: mapLegacyAgentType(QUOTA_AGENT),
    tokens_input: tokensIn,
    tokens_output: tokensOut,
    cost_usd: costUsd,
    model_used: model,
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
    const { message, slot } = body.data
    if (Boolean(message) === Boolean(slot)) return fail('VALIDATION_ERROR', 'Pošljite sporočilo ali izbran podatek')

    // The session alone says who is asking. A user id in the body is ignored.
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    const model = user ? CLAUDE_SONNET : CLAUDE_HAIKU

    const [session, activeCategories] = await Promise.all([loadSession(req, user?.id ?? null), getActiveCategoriesPublic()])
    const categories = activeCategories.map(({ slug, name }) => ({ slug, name }))
    const { state } = session

    // The widget is in Slovenian or English; another language is recognised from the text and kept.
    const previous = state.language
    const usual = previous && !['sl', 'en'].includes(previous) ? previous : body.data.language ?? previous
    const language = message ? detectLanguage(message, usual) : usual ?? 'sl'
    const intent = message ? determineRouting(message, false).intent : 'fill_slot'

    // The trace is a no-op while CONCIERGE_TRACE_ENABLED is off. It never holds the customer's text.
    const owner = user ? { user_id: user.id } : {}
    let servedBy: string = model

    const usage = { tokens_in: 0, tokens_out: 0, cost_usd: 0 }
    const toReply = (
      answer: ConciergeAnswer,
      outcome: { cached?: boolean; fallback?: boolean; limit?: string; cards?: ConciergeCard[] } = {}
    ): ConciergeReply => {
      const cached = outcome.cached ?? false
      logger.info('concierge_reply', {
        request_id: requestId,
        model: message ? servedBy : null, // a chip does not use a model
        intent,
        language,
        ...usage,
        cached,
        fallback_used: outcome.fallback ?? false,
        ...(outcome.limit ? { limit: outcome.limit } : {}),
        signed_in: Boolean(user),
        turn: state.turn_count,
        slots: Object.keys(state.slots), // names only, values are personal
        duration_ms: Date.now() - startedAt,
      })
      return {
        reply: answer.reply,
        actions: answer.actions,
        cards: outcome.cards ?? [],
        canSubmitInquiry: answer.actions.some(({ type }) => type === 'submit_inquiry'),
        meta: { cached, request_id: requestId },
      }
    }
    const fixed = (texts: typeof FALLBACK_REPLY) => fixedAnswer(texts, language, state.slots, categories)
    const fallback = () => ok(toReply(fixed(FALLBACK_REPLY), { fallback: true }))
    /** The limits could not be checked, so no AI call was made (AI_QUOTA_GUARD_ENABLED). */
    const unavailable = () =>
      NextResponse.json(
        {
          ok: false as const,
          error: { code: 'AI_UNAVAILABLE', message: FALLBACK_REPLY[language] },
          data: toReply(fixed(FALLBACK_REPLY), { fallback: true, limit: 'unavailable' }),
        },
        { status: 503, headers: { 'Retry-After': '30' } }
      )
    const limited = (texts: typeof DAILY_LIMIT_REPLY, limit: string, retryAfter: number | string) =>
      NextResponse.json(
        {
          ok: false as const,
          error: { code: 'RATE_LIMITED', message: texts[language] },
          data: toReply(fixed(texts), { limit }),
        },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      )

    const tooFast = await checkAIRateLimit(req, user?.id)
    if (tooFast?.status === 503) return unavailable()
    if (tooFast) return limited(TOO_FAST_REPLY, 'minute', tooFast.headers.get('Retry-After') ?? 60)

    await logExplorationEvent(requestId, 'description_received', {
      ...owner,
      language,
      messageLength: message?.length ?? 0,
      slot: slot?.name ?? null,
    })

    /** Saves the new details and answers with the next question and the cards. */
    const respond = async (answer: Pick<ModelAnswer, 'reply' | 'topic' | 'actions'>, slots: ConciergeSlots, cached = false) => {
      if (answer.topic !== 'other' && slots.category) {
        await logExplorationEvent(requestId, 'category_detected', { ...owner, intent, category: slots.category })
      }
      const { cards, warning, matches } =
        answer.topic === 'other' ? { cards: [], warning: '', matches: [] } : await buildCards(slots, categories, language)
      // The warning is shown once per job. The question stays last.
      const warned = answer.topic === 'new_job' ? null : state.warned
      const reply = warning && warned !== slots.category ? `${answer.reply}\n\n${warning}` : answer.reply
      const composed = composeAnswer({ ...answer, reply }, slots, categories, language)
      Object.assign(state, {
        slots,
        asked: composed.asked ?? (answer.topic === 'other' ? state.asked : null),
        warned: warning && slots.category ? slots.category : warned,
        language,
        last_intent: intent,
        turn_count: state.turn_count + 1,
        last_reply_id: requestId,
      })
      const saved = await saveSession(session)
      // Without the session the next tap would start from nothing.
      if (!saved && !message) return fallback()

      if (matches.length && slots.category) {
        await logMatches(requestId, owner, slots.category, matches)
        await logExplorationEvent(requestId, 'recommendation_generated', { ...owner, source: 'v1', matches: matches.length })
      }

      const res = ok(toReply(composed, { cached, cards }))
      if (saved && session.isNew) setSessionCookie(res, session)
      return res
    }

    // A tapped chip: no model, so it does not count towards the daily limits.
    if (slot) {
      const value = parseSlot(slot.name, slot.value, categories)
      if (!value) return fail('VALIDATION_ERROR', 'Neveljavna vrednost')
      const slots = { ...state.slots, ...value }
      return await respond({ reply: savedReply(slots, categories, language), topic: 'same_job', actions: [] }, slots)
    }
    if (!message) return fail('VALIDATION_ERROR', 'Sporočilo je obvezno')

    const cacheKey = buildCacheKey(`concierge-v2:${session.id}:${slotsHash(state.slots)}:${language}:${message}`)
    const cached = await readCache(cacheKey)
    if (cached) return await respond(cached, mergeSlots(state.slots, cached), true)

    let claim: AIClaim | null = null
    if (user) {
      try {
        if (isAIQuotaGuardOn()) claim = await claimAgentCall(user.id, QUOTA_AGENT, requestId)
        else await assertAgentAllowed(user.id, QUOTA_AGENT)
      } catch (error) {
        if (error instanceof AIQuotaUnavailableError) return unavailable()
        if (error instanceof QuotaExceededError) return limited(DAILY_LIMIT_REPLY, 'user_daily', secondsToUtcMidnight())
        if (error instanceof AgentAccessError) return fail('FORBIDDEN', 'Vaš paket ne vključuje AI pomočnika.', 403)
        throw error
      }
    } else {
      try {
        if (!(await withinGuestDailyLimit(req, requestId))) return limited(DAILY_LIMIT_REPLY, 'guest_daily', secondsToUtcMidnight())
      } catch (error) {
        if (error instanceof AIQuotaUnavailableError) return unavailable()
        throw error
      }
    }

    // Signed-in only: the shared guest budget is reserved at the price of one known model.
    const usePool = Boolean(user) && (isFlagOn('LLM_POOL_ENABLED') || isRouterOn())
    const claudePaused = isRouterOn() && usePool && isPaused('anthropic') && !isPaused('openai')
    const claudeReady = isAIAvailable() && Boolean(process.env.ANTHROPIC_API_KEY) && !claudePaused
    if (!claudeReady && !usePool) {
      await claim?.release()
      return fallback()
    }

    const request = {
      model,
      system: buildConciergePrompt(language, categories),
      message: buildConciergeInput(message, state.slots, state.asked),
      schema: buildOutputSchema(categories),
      parse: (output: unknown) => parseConciergeOutput(output, language, categories),
      replyTokens: 1000,
    } as const

    const maxCostUsd = maxStructuredCost(request)
    if (!user) {
      const budget = await reserveGuestBudget({ requestId, maxCostUsd, model, intent })
      if (budget === 'day') return limited(DAILY_LIMIT_REPLY, 'guest_budget', secondsToUtcMidnight())
      if (budget === 'month') return limited(BUDGET_REPLY.month, 'guest_budget_month', Math.ceil((nextUtcMonth() - Date.now()) / 1000))
      if (budget === 'unavailable') return isAIQuotaGuardOn() || budgetMode() === 'enforce' ? unavailable() : fallback()
    }
    let userBudget: Reservation | null = null
    if (user) {
      try {
        userBudget = await reserveBudget({ userId: user.id }, { model, maxCostUsd })
      } catch (error) {
        await claim?.release()
        if (error instanceof AIQuotaExhaustedError) return limited(BUDGET_REPLY[error.period], `user_budget_${error.period}`, Math.ceil((error.resetAt - Date.now()) / 1000))
        if (error instanceof AIQuotaUnavailableError) return unavailable()
        throw error
      }
    }

    let costUsd = maxCostUsd
    let unclearUsd = 0
    let refused = false
    let answer: ModelAnswer | null = null
    if (claudeReady) {
      try {
        const result = await generateStructured(getAnthropicClient(), request)
        costUsd = result.costUsd
        unclearUsd = result.unclearUsd
        answer = result.data
        refused = isRouterOn() && result.refused
        // A refused question is an answer, one without a usable answer is a failure. A wrong request says nothing about Claude.
        if (isRouterOn() && (result.tokensIn > 0 || !refused)) reportOutcome('anthropic', Boolean(answer) || refused)
        Object.assign(usage, { tokens_in: result.tokensIn, tokens_out: result.tokensOut, cost_usd: costUsd })
      } finally {
        if (!user) await settleGuestBudget(requestId, costUsd)
      }
    }

    if (!answer && user && usePool && !refused) {
      const poolStartedAt = Date.now()
      // Together with Claude the question never costs more or takes longer than these two limits.
      const { data, model: pooledModel, spent } = await generateStructuredFromPool(request, {
        budgetMs: POOL_DEADLINE_MS - (poolStartedAt - startedAt),
        // Measuring must not change who answers, so only 'enforce' leaves less for the pool.
        maxCostUsd: maxCostUsd - (claudeReady ? costUsd : 0) - (budgetMode() === 'enforce' ? unclearUsd : 0),
        exclude: claudeReady ? ['anthropic'] : [],
        last: claudePaused ? 'anthropic' : undefined,
      })
      answer = data
      servedBy = pooledModel ?? (claudeReady ? servedBy : 'pool')
      usage.tokens_in += spent.inputTokens
      usage.tokens_out += spent.outputTokens
      usage.cost_usd += spent.costUsd
    }
    // An unclear outcome of Claude counts at its highest cost, also while the quota guard is off.
    await userBudget?.settle(usage.cost_usd + unclearUsd)
    // Every provider refused the question before running it, so it does not count.
    if (!answer && usage.cost_usd === 0 && (!claudeReady || costUsd === 0)) await claim?.release()
    // One row per question, whoever answered: the daily quota counts rows.
    if (user && usage.tokens_in > 0) {
      await logUsage(user.id, usage.tokens_in, usage.tokens_out, usage.cost_usd, Date.now() - startedAt, servedBy)
    }

    if (!answer) return fallback()
    const slots = mergeSlots(state.slots, answer)
    // An answer that waits for a detail belongs to this moment of the conversation only.
    if (!composeAnswer(answer, slots, categories, language).asked) await setCachedResponse(cacheKey, JSON.stringify(answer))
    return await respond(answer, slots)
  } catch (error) {
    console.error('[api/v1/concierge] Failed:', requestId, error instanceof Error ? error.message : error)
    return fail('INTERNAL_ERROR', 'Prišlo je do napake. Poskusite znova.', 500)
  }
}
