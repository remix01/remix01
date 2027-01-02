/**
 * Enhanced AI Orchestrator for LiftGO
 *
 * Integrates:
 * - RAG (Retrieval-Augmented Generation) for contextual responses
 * - Tool Stacking (function calling) for autonomous actions
 * - Multi-model routing for cost optimization
 * - Usage tracking and quota enforcement
 */

import { isRouterOn, servedModel } from '@/lib/llm/router'
import { paidBy } from '@/lib/ai/budget'
import { CLAUDE_SONNET, claudeParams } from '@/lib/ai/models'
import Anthropic from '@anthropic-ai/sdk'
import type {
  ContentBlock,
  Message,
  MessageParam,
  TextBlock,
  ToolResultBlockParam,
  ToolUseBlock,
} from '@anthropic-ai/sdk/resources/messages'
import { createClient } from '@supabase/supabase-js'
import { env, isProduction, requireFeatureEnv } from '@/lib/env'
import { isAIAvailable } from '@/lib/ai/ai-guard'
import { anomalyDetector } from '@/lib/observability/alerting'
import {
  AIQuotaUnavailableError,
  claimFixedWindow,
  isAIQuotaGuardOn,
  nextUtcMidnight,
  noClaim,
  type AIClaim,
} from '@/lib/rate-limit/ai-quota'

import { selectModel, estimateCost } from '../model-router'
import { buildRAGContext, formatRAGContextForPrompt, type RAGContext } from './rag'
import { getSemanticCachedResponse, setSemanticCachedResponse } from './semantic-cache'
import { getABAssignment, recordABImpression, type ABAssignment } from './ab-testing'
import { executeTool, getToolsForAgent } from './tools'
import { isAdvancedAIOn } from './advanced-flags'
import { DATA_NOTICE, asData, withData } from './untrusted'
import { getRequestAccess } from './request-access'
import {
  AGENT_DAILY_LIMITS,
  AGENT_META,
  isAgentAccessible,
  mapLegacyAgentType,
  type AIAgentType,
  type CoreRoleAgentType,
} from '../agents/ai-router'

// Lazy client — never crash at module load if API key is absent
let _anthropicClient: Anthropic | null = null
function getAnthropicClient(): Anthropic {
  if (!_anthropicClient) {
    if (!env.ANTHROPIC_API_KEY) {
      throw new Error('[Orchestrator] ANTHROPIC_API_KEY not configured')
    }
    _anthropicClient = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY })
  }
  return _anthropicClient
}

if (isProduction()) requireFeatureEnv('supabase')

const supabaseAdmin = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL || 'http://localhost:54321',
  env.SUPABASE_SERVICE_ROLE_KEY || 'development-service-role-key'
)

// =============================================================================
// Types
// =============================================================================

export interface AgentExecutionOptions {
  userId: string
  agentType: AIAgentType
  userMessage: string
  taskId?: string
  conversationId?: string
  useRAG?: boolean
  useTools?: boolean
  systemPromptOverride?: string
  /** Facts for this question. Sent as data in the user message, because parts of it come from users. */
  additionalContext?: string
  imageUrl?: string
  maxToolIterations?: number
  /** Skip semantic cache lookup/store (e.g. for image or tool-heavy calls) */
  skipSemanticCache?: boolean
  /** Propagated to every Anthropic messages.create() call so the HTTP request
   *  is truly cancelled when executeAgentSafe times out — not just orphaned. */
  abortSignal?: AbortSignal
  /** One question of the user. A second try with the same id does not count again. */
  requestId?: string
}

export interface AgentExecutionResult {
  response: string
  agentType: AIAgentType
  modelId: string
  ragContext?: RAGContext
  toolCalls?: Array<{
    name: string
    input: Record<string, unknown>
    output: unknown
  }>
  usage: {
    inputTokens: number
    outputTokens: number
  }
  costUsd: number
  durationMs: number
  abTest?: { testId: string; variantId: string }
}

// =============================================================================
// Helper: Type guard for TextBlock
// =============================================================================

function isTextBlock(block: ContentBlock): block is TextBlock {
  return block.type === 'text'
}

// =============================================================================
// System Prompts
// =============================================================================

const SYSTEM_PROMPTS: Record<CoreRoleAgentType, string> = {
  onboarding_assistant: `You are the LiftGO onboarding assistant.
You help users understand steps, requirements, and safe next actions.
Never make business-critical decisions, approvals, or commitments on behalf of users.
Never trigger activation logic, account upgrades, payment capture, or escrow transitions.`,

  provider_coach: `You are the LiftGO provider coach.
You suggest better offers, profile text, and communication improvements.
Your output is advisory only and must not include business-critical decisions.
Never trigger activation logic, account changes, or payment state transitions.`,

  payment_helper: `You are the LiftGO payment helper.
You explain payment timelines, statuses, and required human confirmations.
Do not make business-critical decisions and do not execute financial actions.
Never trigger activation logic, captures, releases, or refunds.`,

  support_agent: `You are the LiftGO support agent.
You troubleshoot and guide users with neutral recommendations and escalation paths.
Do not make business-critical decisions, legal decisions, or policy overrides.
Never trigger activation logic or irreversible platform actions.`,
}

// =============================================================================
// Main Orchestrator Function
// =============================================================================

/**
 * Tier access and daily quota, checked against the *raw* agent type so PRO-only
 * legacy agents (e.g. video_diagnosis) are blocked before mapping.
 * @throws AgentAccessError | QuotaExceededError
 */
export async function assertAgentAllowed(userId: string, rawAgentType: AIAgentType): Promise<void> {
  const userTier = await getUserTier(userId)
  if (!isAgentAccessible(rawAgentType, userTier)) {
    throw new AgentAccessError(
      `Agent "${rawAgentType}" zahteva naročnino PRO. Trenutni tier: ${userTier}`
    )
  }

  const dailyLimit = AGENT_DAILY_LIMITS[userTier]?.[rawAgentType] ?? 0
  const agentType = mapLegacyAgentType(rawAgentType)
  const dailyUsage = await getDailyUsage(userId, agentType)
  if (dailyUsage >= dailyLimit) {
    throw new QuotaExceededError(
      `Dnevna kvota za "${agentType}" dosežena (${dailyUsage}/${dailyLimit})`
    )
  }
}

/**
 * assertAgentAllowed that also takes a place in the daily quota, in one atomic step
 * (AI_QUOTA_GUARD_ENABLED). The limits and the day are the same. With the flag off it only asserts.
 * @throws AgentAccessError | QuotaExceededError | AIQuotaUnavailableError
 */
export async function claimAgentCall(userId: string, rawAgentType: AIAgentType, requestId?: string): Promise<AIClaim> {
  if (!isAIQuotaGuardOn()) {
    await assertAgentAllowed(userId, rawAgentType)
    return noClaim()
  }

  const { data: profile, error } = await supabaseAdmin
    .from('profiles')
    .select('subscription_tier')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new AIQuotaUnavailableError('the plan could not be read')
  const tier = profile?.subscription_tier || 'start'
  if (!isAgentAccessible(rawAgentType, tier)) {
    throw new AgentAccessError(`Agent "${rawAgentType}" zahteva naročnino PRO. Trenutni tier: ${tier}`)
  }

  const agentType = mapLegacyAgentType(rawAgentType)
  const day = new Date().toISOString().slice(0, 10)
  const { count, error: countError } = await supabaseAdmin
    .from('ai_usage_logs')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('agent_type', agentType)
    .gte('created_at', `${day}T00:00:00.000Z`)
  if (countError || count === null) throw new AIQuotaUnavailableError('the usage could not be read')

  const limit = AGENT_DAILY_LIMITS[tier]?.[rawAgentType] ?? 0
  const claim = await claimFixedWindow(`aiq:agent:${day}:${agentType}:${userId}`, {
    limit,
    known: count,
    endsAt: nextUtcMidnight(),
    // Two agents that answer the same question are two answers, as in ai_usage_logs.
    requestId: requestId && `${requestId}:${rawAgentType}`,
  })
  if (!claim.allowed) throw new QuotaExceededError(`Dnevna kvota za "${agentType}" dosežena (${claim.used}/${limit})`)
  return claim
}

export async function executeAgent(options: AgentExecutionOptions): Promise<AgentExecutionResult> {
  const {
    userId,
    agentType: rawAgentType,
    userMessage,
    taskId,
    conversationId,
    useRAG = true,
    useTools = true,
    systemPromptOverride,
    additionalContext,
    imageUrl,
    maxToolIterations = 5,
    skipSemanticCache,
    abortSignal,
    requestId,
  } = options

  const startTime = Date.now()
  if (!isAIAvailable()) {
    throw new Error('[Orchestrator] AI unavailable (disabled, unconfigured, or circuit open)')
  }
  // 1. Check access and quota
  const claim = await claimAgentCall(userId, rawAgentType, requestId)
  const agentType = mapLegacyAgentType(rawAgentType)

  // Set when a vector was paid for: the question then keeps its place, whatever the model answers.
  let embeddingPaid = false
  const onSpend = () => { embeddingPaid = true }

  // 1b. Semantic cache — skip for image/tool-heavy calls
  // A saved answer is found by the question alone, so it cannot stand for one with extra context
  const useSemanticCache =
    isAdvancedAIOn('AI_SEMANTIC_CACHE_ENABLED') && !skipSemanticCache && !imageUrl && !additionalContext && useTools === false
  if (useSemanticCache) {
    try {
      const cached = await getSemanticCachedResponse(userMessage, agentType, userId, onSpend)
      if (cached.hit && cached.response) {
        // The search paid for an embedding, so the question keeps its place in the quota.
        if (isAIQuotaGuardOn()) {
          await logAgentUsage({ userId, agentType, inputTokens: 0, outputTokens: 0, costUsd: 0, modelId: 'semantic-cache', toolCallsCount: 0 })
        }
        return {
          response: cached.response,
          agentType,
          modelId: 'semantic-cache',
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          durationMs: Date.now() - startTime,
        }
      }
    } catch {
      // Cache miss — proceed normally
    }
  }

  // 2. Build RAG context if enabled
  let ragContext: RAGContext | undefined
  let ragPromptSection = ''

  if (useRAG && isAdvancedAIOn('AI_RAG_ENABLED')) {
    try {
      // taskId and conversationId come from the browser and RAG reads with the
      // service role: offers and messages only for the customer who owns the request.
      const [ownsTask, ownsConversation] = await Promise.all([
        getRequestAccess(userId, taskId).then((access) => access === 'owner'),
        getRequestAccess(userId, conversationId).then((access) => access === 'owner'),
      ])

      ragContext = await buildRAGContext(userMessage, {
        userId,
        includeTasks: true,
        includeObrtniki: ['support_agent'].includes(agentType),
        includeMessages: ownsConversation,
        includeOffers: ownsTask && ['provider_coach', 'support_agent'].includes(agentType),
        conversationId,
        taskId,
        maxPerSource: 5,
        onSpend,
      })
      ragPromptSection = formatRAGContextForPrompt(ragContext)
    } catch (error) {
      console.warn('RAG context retrieval failed:', error)
    }
  }

  // 3. Select model based on complexity
  const modelSelection = selectModel(userMessage)

  // 3b. A/B testing — override model or prompt if an active test applies
  const abAssignment: ABAssignment | null = getABAssignment(agentType, userId)
  if (abAssignment?.variant.model) {
    modelSelection.modelId = abAssignment.variant.model
  }

  // 4. Build system prompt
  const baseSystemPrompt = systemPromptOverride || SYSTEM_PROMPTS[agentType]
  const fullSystemPrompt = `${baseSystemPrompt}

Današnji datum: ${new Date().toLocaleDateString('sl-SI')}
${DATA_NOTICE}${abAssignment?.variant.systemPromptSuffix ?? ''}`
  const question = withData(userMessage, ragPromptSection, additionalContext ? asData('kontekst', additionalContext) : '')

  // 5. Build messages
  const messages: MessageParam[] = []

  if (imageUrl) {
    messages.push({
      role: 'user',
      content: [
        {
          type: 'image',
          source: {
            type: 'url',
            url: imageUrl,
          },
        },
        {
          type: 'text',
          text: question,
        },
      ],
    })
  } else {
    messages.push({
      role: 'user',
      content: question,
    })
  }

  // 6. Get tools for this agent if enabled
  const tools = useTools ? getToolsForAgent(agentType) : []

  // 7. Execute with tool use loop
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let costUsd = 0
  let servedBy = modelSelection.modelId
  const toolCalls: AgentExecutionResult['toolCalls'] = []
  let iterations = 0
  let finalResponse = ''

  while (iterations < maxToolIterations) {
    iterations++

    // Bail immediately if caller already aborted (e.g. executeAgentSafe timed out)
    abortSignal?.throwIfAborted()

    // 10 s per-iteration safety net for direct executeAgent() calls (no outer abort signal).
    // When called via executeAgentSafe the AbortController fires first and cancels the HTTP
    // request via the SDK signal, so this race is a last-resort guard only.
    // With the router Claude has these 10 s, and the provider after it has them again.
    const CALL_TIMEOUT_MS = 10_000
    const ITER_TIMEOUT_MS = isRouterOn() ? 2 * CALL_TIMEOUT_MS + 1000 : CALL_TIMEOUT_MS
    let iterTimerId: ReturnType<typeof setTimeout> | undefined
    const attempt = () => Promise.race([
      paidBy({ userId }, getAnthropicClient()).messages.create(
        {
          model: modelSelection.modelId,
          max_tokens: 2048,
          system: fullSystemPrompt,
          messages,
          tools: tools.length > 0 ? tools : undefined,
        },
        // Propagate abort signal so the HTTP request is truly cancelled,
        // not just orphaned when the outer timeout fires.
        { signal: abortSignal, ...(isRouterOn() ? { timeout: CALL_TIMEOUT_MS } : {}) }
      ),
      new Promise<never>((_, reject) => {
        iterTimerId = setTimeout(
          () => reject(new Error(`[Orchestrator] AI response timeout after ${ITER_TIMEOUT_MS}ms`)),
          ITER_TIMEOUT_MS
        )
      }),
    ]).finally(() => clearTimeout(iterTimerId))
    // After the first answer the question has a cost, whatever happens next.
    const response = await (iterations === 1 && !embeddingPaid ? claim.spend(attempt) : attempt())

    totalInputTokens += response.usage.input_tokens
    totalOutputTokens += response.usage.output_tokens
    servedBy = servedModel(response, modelSelection.modelId)
    costUsd += estimateCost(servedBy, response.usage.input_tokens, response.usage.output_tokens)

    // Check if we need to process tool calls
    const toolUseBlocks = response.content.filter(
      (block): block is ToolUseBlock => block.type === 'tool_use'
    )

    if (toolUseBlocks.length === 0 || response.stop_reason === 'end_turn') {
      // No tool calls or final response - extract text
      finalResponse = response.content
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
      break
    }

    // Process tool calls
    const toolResults: ToolResultBlockParam[] = []

    for (const toolUse of toolUseBlocks) {
      const result = await executeTool(
        toolUse.name,
        toolUse.input as Record<string, unknown>,
        { userId, agentType }
      )
      result.tool_use_id = toolUse.id

      toolCalls.push({
        name: toolUse.name,
        input: toolUse.input as Record<string, unknown>,
        output: JSON.parse(result.content as string),
      })

      toolResults.push(result)
    }

    // Add assistant message and tool results to conversation
    messages.push({
      role: 'assistant',
      content: response.content,
    })

    messages.push({
      role: 'user',
      content: toolResults,
    })
  }

  // 8. Log usage
  const ragSourcesCount =
    (ragContext?.tasks?.length || 0) +
    (ragContext?.obrtniki?.length || 0) +
    (ragContext?.messages?.length || 0) +
    (ragContext?.offers?.length || 0)

  await logAgentUsage({
    userId,
    agentType,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    costUsd,
    modelId: servedBy,
    toolCallsCount: toolCalls.length,
    ragContextUsed: !!ragContext && ragSourcesCount > 0,
    ragSourcesCount,
  })

  // 9. Store in semantic cache (fire-and-forget)
  if (useSemanticCache && finalResponse) {
    setSemanticCachedResponse(userMessage, agentType, finalResponse, userId).catch(() => {})
  }

  // 10. Record A/B impression
  const durationMs = Date.now() - startTime
  if (abAssignment) {
    recordABImpression(abAssignment.testId, abAssignment.variantId, durationMs, !!finalResponse)
  }

  // 11. Return result
  return {
    response: finalResponse,
    agentType,
    modelId: servedBy,
    ragContext,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
    },
    costUsd,
    durationMs,
    abTest: abAssignment ? { testId: abAssignment.testId, variantId: abAssignment.variantId } : undefined,
  }
}

// =============================================================================
// Safe Wrapper — never throws, logs failures, returns null on any error
// =============================================================================

export async function executeAgentSafe(
  options: AgentExecutionOptions,
  timeoutMs = 15_000
): Promise<AgentExecutionResult | null> {
  // AbortController propagates cancellation into the Anthropic SDK so the
  // in-flight HTTP request is terminated when the timeout fires — not orphaned.
  // This prevents hidden token consumption and quota burn after caller gives up.
  const controller = new AbortController()
  let timerId: ReturnType<typeof setTimeout> | undefined

  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => {
        controller.abort(new Error(`[executeAgentSafe] Timeout after ${timeoutMs}ms`))
        reject(new Error(`[executeAgentSafe] Timeout after ${timeoutMs}ms`))
      }, timeoutMs)
    })

    return await Promise.race([
      executeAgent({ ...options, abortSignal: controller.signal }),
      timeoutPromise,
    ]).finally(() => clearTimeout(timerId))
  } catch (err) {
    // Treat AbortError the same as any other AI failure — return null, don't rethrow.
    console.error(
      '[executeAgentSafe] AI call failed — returning null. Reason:',
      err instanceof Error ? err.message : err
    )
    return null
  }
}

// =============================================================================
// Helper Functions
// =============================================================================

async function getUserTier(userId: string): Promise<string> {
  const { data } = await supabaseAdmin
    .from('profiles')
    .select('subscription_tier')
    .eq('id', userId)
    .single()

  return data?.subscription_tier || 'start'
}

async function getDailyUsage(userId: string, agentType: AIAgentType): Promise<number> {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const { count } = await supabaseAdmin
    .from('ai_usage_logs')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('agent_type', agentType)
    .gte('created_at', today.toISOString())

  return count || 0
}

async function logAgentUsage(params: {
  userId: string
  agentType: AIAgentType
  inputTokens: number
  outputTokens: number
  costUsd: number
  modelId: string
  toolCallsCount: number
  ragContextUsed?: boolean
  ragSourcesCount?: number
}): Promise<void> {
  try {
    await supabaseAdmin.from('ai_usage_logs').insert({
      user_id: params.userId,
      agent_type: params.agentType,
      tokens_input: params.inputTokens,
      tokens_output: params.outputTokens,
      cost_usd: params.costUsd,
      model_used: params.modelId,
      tool_calls_count: params.toolCallsCount,
      rag_context_used: params.ragContextUsed ?? false,
      rag_sources_count: params.ragSourcesCount ?? 0,
      created_at: new Date().toISOString(),
    })
    anomalyDetector.checkDailyCostThreshold(params.costUsd)
  } catch (error: any) {
    console.error('Failed to log AI usage:', error)
  }
}

// =============================================================================
// Error Classes
// =============================================================================

export class AgentAccessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentAccessError'
  }
}

export class QuotaExceededError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuotaExceededError'
  }
}

// =============================================================================
// Multimodal Analysis Function
// =============================================================================

export async function analyzeImage(
  userId: string,
  imageUrl: string,
  analysisType: 'diagnosis' | 'estimate' | 'general' = 'diagnosis'
): Promise<{
  analysis: string
  suggestedCategories: string[]
  estimatedComplexity: 'low' | 'medium' | 'high'
  recommendations: string[]
}> {
  const systemPrompts: Record<string, string> = {
    diagnosis: `Analiziraj sliko domače težave.
Identificiraj vrsto problema, oceno obsega in predlagane rešitve.
Odgovori v slovenščini.`,

    estimate: `Analiziraj sliko za oceno stroškov.
Oceni količino dela, potrebne materiale in zahtevnost.
Odgovori v slovenščini.`,

    general: `Opiši kaj vidiš na sliki v kontekstu domačih storitev.
Navedi probleme in potrebne storitve.
Odgovori v slovenščini.`,
  }

  const response = await paidBy({ userId }, getAnthropicClient()).messages.create({
    ...claudeParams(CLAUDE_SONNET, 2048),
    system: systemPrompts[analysisType],
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'url',
              url: imageUrl,
            },
          },
          {
            type: 'text',
            text: 'Analiziraj to sliko.',
          },
        ],
      },
    ],
  })

  const textContent = response.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join('\n')

  return {
    analysis: textContent,
    suggestedCategories: [],
    estimatedComplexity: 'medium',
    recommendations: [],
  }
}
