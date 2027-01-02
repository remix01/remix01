import { NextRequest, NextResponse } from 'next/server'
import { aiLimitResponse } from '@/lib/rate-limit/ai-quota'
import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { buildCacheKey, getCachedResponse, setCachedResponse } from '@/lib/ai-cache'
import { selectModel, estimateCost } from '@/lib/model-router'
import { getAgentDefinition } from '@/lib/agents/ai-definitions'
import { AGENT_META } from '@/lib/agents/ai-router'
import type { AIAgentType } from '@/lib/agents/ai-router'
import { DATA_NOTICE, asData, clipFields, withData } from '@/lib/ai/untrusted'
import { COMPARISON_MAX, OFFER_COLUMNS, comparisonWarnings, describeOffer, fitOffers, missingNotice } from '@/lib/ai/offers-prompt'
import { getRequestAccess } from '@/lib/ai/request-access'
import {
  loadAiUsageProfile,
  normalizeDailyUsageWindow,
  evaluateAgentTierAccess,
  claimDailyMessage,
} from '@/lib/agents/route-access-policy'
import { logAgentUsage } from '@/lib/agents/usage-logging'
import { checkAIRateLimit } from '@/lib/rate-limit/limiters'

// ── Configuration Constants ────────────────────────────────────────────────
/**
 * AI model and token configuration
 */
const AI_CONFIG = {
  /** Maximum tokens allowed per API request */
  MAX_TOKENS: 800,
  /** Longest message of a user, in characters */
  MAX_MESSAGE_LENGTH: 8000,
  /** Number of previous messages to keep for context window efficiency */
  HISTORY_CONTEXT_LIMIT: 20,
  /** Maximum characters to store from user messages in logs */
  MESSAGE_LOG_PREVIEW_LENGTH: 500,
} as const

type StoredMessage = {
  role: 'user' | 'agent'
  content: string
  timestamp: number
  /** The request whose offers were compared. One conversation holds them all. */
  povprasevanjeId?: string
}

type Params = { params: Promise<{ agentType: string }> }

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

function isValidAgentType(agentType: string): agentType is AIAgentType {
  return agentType in AGENT_META
}

// POST — send message to agent
export async function POST(req: NextRequest, { params }: Params) {
  try {
    const { agentType } = await params
    if (!isValidAgentType(agentType)) {
      return fail('Neveljaven tip agenta.', 400, 'INVALID_AGENT_TYPE')
    }

    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return fail('Nepooblaščen dostop.', 401, 'UNAUTHORIZED')

    const rateLimitResponse = await checkAIRateLimit(req, user.id)
    if (rateLimitResponse) return rateLimitResponse

    if (!process.env.ANTHROPIC_API_KEY) {
      return fail('Agent ni konfiguriran.', 503, 'AGENT_NOT_CONFIGURED')
    }

    const { message, context } = await req.json()
    if (typeof message !== 'string' || !message.trim()) {
      return fail('Sporočilo je obvezno.', 400, 'VALIDATION_ERROR')
    }
    if (message.length > AI_CONFIG.MAX_MESSAGE_LENGTH) {
      return fail('Sporočilo je predolgo.', 400, 'VALIDATION_ERROR')
    }

    // Load user profile + normalize daily window via shared access policy
    const profile = await loadAiUsageProfile(user.id)
    const tier = (profile?.subscription_tier ?? 'start') as string
    const usedToday = await normalizeDailyUsageWindow(user.id, profile)

    // Tier access check
    const access = evaluateAgentTierAccess(agentType as AIAgentType, tier)
    if (!access.allowed) {
      return fail(
        'Ta agent je na voljo samo za PRO naročnike.',
        403,
        'FORBIDDEN',
        {
          upgrade_required: true,
          upgrade_url: '/obrtnik/narocnina',
        }
      )
    }

    // Daily limit check
    const dailyLimit = access.dailyLimit
    if (dailyLimit === 0) {
      return fail('Ta agent ni dostopen z vašim paketom.', 403, 'FORBIDDEN', { upgrade_required: true })
    }

    if (usedToday >= dailyLimit) {
      return fail(
        `Dnevni limit dosežen (${dailyLimit} sporočil). Poskusite jutri.`,
        429,
        'LIMIT_REACHED',
        { limit_reached: true, used: usedToday, limit: dailyLimit }
      )
    }

    // Load agent definition + system prompt
    const agentDef = await getAgentDefinition(agentType)

    // Offers are never taken from the browser: it says only which request, and only the owner may compare
    const comparing = agentType === 'offer_comparison' && context && Object.keys(context).length > 0
    const povprasevanjeId = comparing ? context.povprasevanjeId : undefined
    if (comparing && typeof povprasevanjeId !== 'string') {
      return fail('Osvežite stran in poskusite znova.', 400, 'VALIDATION_ERROR')
    }
    const comparison = comparing ? await loadComparison(user.id, povprasevanjeId) : null
    if (comparing && !comparison) return fail('Povpraševanje ni najdeno.', 404, 'NOT_FOUND')
    // The button also counts declined and withdrawn offers; without two open ones nothing is paid
    if (comparison && comparison.count < 2) {
      return fail('Za primerjavo potrebujete vsaj 2 aktivni ponudbi.', 400, 'VALIDATION_ERROR')
    }

    // The context comes from the browser: data next to the question, not part of the instructions
    const contextData = comparison?.data ?? (context && Object.keys(context).length > 0 ? asData('kontekst', context) : '')
    const systemPrompt = [agentDef.system_prompt, contextData && DATA_NOTICE, comparison?.notice].filter(Boolean).join('\n\n')

    // Load conversation history for this agent
    const { data: conv } = await supabaseAdmin
      .from('ai_agent_conversations')
      .select('id, messages')
      .eq('user_id', user.id)
      .eq('agent_type', agentType)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    const isStoredMessage = (m: unknown): m is StoredMessage =>
      typeof m === 'object' && m !== null &&
      'role' in m && 'content' in m && 'timestamp' in m
    const history: StoredMessage[] = Array.isArray(conv?.messages)
      ? conv.messages.filter(isStoredMessage)
      : []
    // Remap conv to typed shape so persistConversation receives StoredMessage[]
    const typedConv = conv ? { id: conv.id, messages: history } : null

    // Keep last N messages for context window efficiency
    // Answers about the offers of another request would be wrong here
    const relevant = comparing ? history.filter((m) => m.povprasevanjeId === povprasevanjeId) : history
    const claudeMessages = relevant.slice(-AI_CONFIG.HISTORY_CONTEXT_LIMIT).map(m => ({
      role: (m.role === 'agent' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: m.content,
    }))

    // Cache only for simple haiku agents (not offer_writing/comparison which use context)
    const useCache = agentDef.model_preference === 'haiku' || agentDef.model_preference === 'auto'
    const noContextProvided = !context || Object.keys(context).length === 0
    const cacheKey = useCache && noContextProvided ? buildCacheKey(JSON.stringify([agentType, user.id, claudeMessages, message])) : null

    // Saved answers count too
    const claim = await claimDailyMessage(user.id, profile, usedToday, dailyLimit)
    if (!claim.allowed) {
      return fail(
        `Dnevni limit dosežen (${dailyLimit} sporočil). Poskusite jutri.`,
        429,
        'LIMIT_REACHED',
        { limit_reached: true, used: claim.used, limit: dailyLimit }
      )
    }

    if (cacheKey) {
      const cached = await getCachedResponse(cacheKey)
      if (cached) {
        await persistConversation(user.id, agentType, typedConv, history, message, cached)
        await logUsage(user.id, agentType, 'cached', 0, 0, 0, 0, cacheKey, message)
        return success({
          message: cached,
          cached: true,
          agent: agentType,
          usage: { used: claim.used, limit: dailyLimit === Infinity ? null : dailyLimit },
        })
      }
    }

    // Select model based on agent preference
    const modelPref = agentDef.model_preference
    const modelSelection =
      modelPref === 'sonnet'
        ? { modelId: 'claude-sonnet-4-6', reason: 'agent config', complexityScore: 5 }
        : modelPref === 'haiku'
          ? { modelId: 'claude-haiku-4-5-20251001', reason: 'agent config', complexityScore: 1 }
          : selectModel(message)

    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
    const startTime = Date.now()

    const response = await claim.spend(() => client.messages.create({
      model: modelSelection.modelId,
      max_tokens: AI_CONFIG.MAX_TOKENS,
      system: systemPrompt,
      messages: [...claudeMessages, { role: 'user', content: withData(message, contextData) }],
    }))

    const responseMs = Date.now() - startTime
    const assistantText = response.content
      .filter(b => b.type === 'text')
      .map(b => (b as { type: 'text'; text: string }).text)
      .join('')
      // Written here and not left to the model: an incomplete comparison must never look complete
      .concat(...(comparison?.warnings ?? []).map((warning) => `\n\n⚠️ ${warning}`))

    const inputTokens = response.usage.input_tokens
    const outputTokens = response.usage.output_tokens
    const costUsd = estimateCost(modelSelection.modelId, inputTokens, outputTokens)
    const modelShortName = modelSelection.modelId.includes('haiku') ? 'haiku-4' : 'sonnet-4'

    if (cacheKey) await setCachedResponse(cacheKey, assistantText)
    await persistConversation(user.id, agentType, typedConv, history, message, assistantText, povprasevanjeId)
    await logUsage(user.id, agentType, modelShortName, inputTokens, outputTokens, costUsd, responseMs, cacheKey, message)

    console.log(`[agent/${agentType}] model=${modelSelection.modelId} tokens=${inputTokens}+${outputTokens} cost=$${costUsd.toFixed(6)}`)

    return success({
      message: assistantText,
      cached: false,
      agent: agentType,
      model: modelSelection.modelId,
      usage: { used: claim.used, limit: dailyLimit === Infinity ? null : dailyLimit },
    })
  } catch (error) {
    const refused = aiLimitResponse(error)
    if (refused) return refused
    console.error('[agent/dynamic] error:', error)
    const status = error instanceof Anthropic.APIError ? error.status : 500
    return fail('Napaka pri procesiranju. Poskusite znova.', status, error instanceof Anthropic.APIError ? 'AI_API_ERROR' : 'INTERNAL_ERROR')
  }
}

// GET — load conversation history
export async function GET(req: NextRequest, { params }: Params) {
  try {
    const { agentType } = await params
    if (!isValidAgentType(agentType)) {
      return fail('Neveljaven tip agenta.', 400, 'INVALID_AGENT_TYPE')
    }

    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return fail('Nepooblaščen dostop.', 401, 'UNAUTHORIZED')

    const { data } = await supabaseAdmin
      .from('ai_agent_conversations')
      .select('messages')
      .eq('user_id', user.id)
      .eq('agent_type', agentType)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // The dialog of a request shows only the comparison of its own offers
    const povprasevanjeId = req.nextUrl.searchParams.get('povprasevanjeId')
    if (povprasevanjeId && Array.isArray(data?.messages)) {
      return success({ messages: data.messages.filter((m: any) => m?.povprasevanjeId === povprasevanjeId) })
    }
    return success({ messages: data?.messages ?? [] })
  } catch {
    return success({ messages: [] })
  }
}

// DELETE — archive conversation
export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const { agentType } = await params
    if (!isValidAgentType(agentType)) {
      return fail('Neveljaven tip agenta.', 400, 'INVALID_AGENT_TYPE')
    }

    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return fail('Nepooblaščen dostop.', 401, 'UNAUTHORIZED')

    // The dialog of a request shows only its own comparison, so it clears only that one
    const povprasevanjeId = req.nextUrl.searchParams.get('povprasevanjeId')
    if (povprasevanjeId) {
      const { data, error } = await supabaseAdmin.from('ai_agent_conversations').select('id, messages')
        .eq('user_id', user.id).eq('agent_type', agentType).eq('status', 'active')
      if (error) return fail('Pogovora ni bilo mogoče počistiti.', 500, 'INTERNAL_ERROR')
      for (const { id, messages } of data ?? []) {
        if (!Array.isArray(messages)) continue
        const kept = messages.filter((m: any) => m?.povprasevanjeId !== povprasevanjeId)
        if (kept.length === messages.length) continue
        const { error } = await supabaseAdmin.from('ai_agent_conversations').update({ messages: kept }).eq('id', id)
        if (error) return fail('Pogovora ni bilo mogoče počistiti.', 500, 'INTERNAL_ERROR')
      }
      return success({ success: true })
    }

    await supabaseAdmin
      .from('ai_agent_conversations')
      .update({ status: 'archived' })
      .eq('user_id', user.id)
      .eq('agent_type', agentType)
      .eq('status', 'active')

    return success({ success: true })
  } catch {
    return fail('Napaka pri brisanju.', 500, 'INTERNAL_ERROR')
  }
}

// ── helpers ───────────────────────────────────────────────────────────[...]

/** The request and its offers from the database, or null when it is not the user's own. */
async function loadComparison(userId: string, povprasevanjeId: string) {
  if ((await getRequestAccess(userId, povprasevanjeId)) !== 'owner') return null
  const [request, offers] = await Promise.all([
    supabaseAdmin.from('povprasevanja').select('title, description, budget_min, budget_max').eq('id', povprasevanjeId).maybeSingle(),
    supabaseAdmin.from('ponudbe').select(OFFER_COLUMNS).eq('povprasevanje_id', povprasevanjeId)
      .in('status', ['poslana', 'sprejeta']).order('id'),
  ])
  // Without them the model would compare nothing and could make something up
  const failed = request.error ?? offers.error
  if (failed) throw new Error(`[agent/offer_comparison] ${failed.message}`)

  const fitted = fitOffers((offers.data ?? []).map((offer: any) => ({ ...describeOffer(offer), status: offer.status })), COMPARISON_MAX)
  return {
    count: offers.data?.length ?? 0,
    data: withData(
      asData('ponudbe', fitted.offers, COMPARISON_MAX),
      asData('povpraševanje', clipFields({ ...request.data }, { title: 300, description: 4000 }), 6000),
    ),
    notice: missingNotice(fitted, 'odgovor'),
    warnings: comparisonWarnings(fitted, fitted.offers.map(({ id }) => ({ offerId: id }))),
  }
}

async function persistConversation(
  userId: string,
  agentType: string,
  existingConv: { id: string; messages: StoredMessage[] } | null,
  history: StoredMessage[],
  userMessage: string,
  assistantText: string,
  povprasevanjeId?: string,
) {
  const about = povprasevanjeId ? { povprasevanjeId } : {}
  const updatedHistory: StoredMessage[] = [
    ...history,
    { role: 'user', content: userMessage, timestamp: Date.now(), ...about },
    { role: 'agent', content: assistantText, timestamp: Date.now(), ...about },
  ]

  if (existingConv?.id) {
    await supabaseAdmin
      .from('ai_agent_conversations')
      .update({ messages: updatedHistory, updated_at: new Date().toISOString() })
      .eq('id', existingConv.id)
  } else {
    await supabaseAdmin.from('ai_agent_conversations').insert({
      user_id: userId,
      agent_type: agentType,
      messages: updatedHistory,
      status: 'active',
    })
  }
}

async function logUsage(
  userId: string,
  agentType: string,
  modelShortName: string,
  inputTokens: number,
  outputTokens: number,
  costUsd: number,
  responseMs: number,
  cacheKey: string | null,
  message: string,
) {
  // Awaited: this row is what counts the question (trigger trg_ai_usage_increment)
  await logAgentUsage({
    userId,
    modelUsed: modelShortName,
    tokensInput: inputTokens,
    tokensOutput: outputTokens,
    costUsd,
    responseCached: modelShortName === 'cached',
    messageHash: cacheKey,
    userMessage: message,
    responseTimeMs: responseMs,
    agentType,
    messagePreviewLimit: AI_CONFIG.MESSAGE_LOG_PREVIEW_LENGTH,
  })
}
