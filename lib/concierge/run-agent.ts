import 'server-only'

import { randomUUID } from 'crypto'
import {
  AgentAccessError,
  QuotaExceededError,
  assertAgentAllowed,
  claimAgentCall,
  executeAgent,
  type AgentExecutionOptions,
} from '@/lib/ai/orchestrator'
import { isAIAvailable } from '@/lib/ai/ai-guard'
import { DATA_NOTICE, asData, withData } from '@/lib/ai/untrusted'
import { mapLegacyAgentType } from '@/lib/agents/ai-router'
import { hasAnthropicAI } from '@/lib/env'
import { isRouterOn } from '@/lib/llm/router'
import { callLLM } from '@/lib/llm/pool'
import { AIQuotaUnavailableError, isAIQuotaGuardOn } from '@/lib/rate-limit/ai-quota'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isFlagOn } from './flags'

const POOL_SYSTEM_PROMPT = `You are the LiftGO support agent for home services in Slovenia.
Give neutral, practical guidance in the user's language.
Never promise prices, make decisions for the user, or recommend a specific craftsman.`

/**
 * executeAgent, plus a provider fallback when LLM_POOL_ENABLED.
 * executeAgent stays first because it enforces tier and quota and owns RAG and
 * tools; its access and quota refusals are final and never reach the pool.
 * When it stops before those checks (no API key, open circuit) they run here,
 * so a pool with only Ollama configured still works and still counts.
 */
export async function runConciergeAgent(input: AgentExecutionOptions): Promise<{ response: string }> {
  // Claude and the pool answer the same question, so they share one id and one place in the quota.
  const options = isAIQuotaGuardOn() ? { ...input, requestId: input.requestId ?? randomUUID() } : input
  try {
    return await executeAgent(options)
  } catch (error) {
    if (
      !isFlagOn('LLM_POOL_ENABLED') ||
      (isRouterOn() && isAIAvailable() && hasAnthropicAI()) || // executeAgent has already asked the other provider
      error instanceof AgentAccessError ||
      error instanceof QuotaExceededError ||
      error instanceof AIQuotaUnavailableError ||
      options.abortSignal?.aborted ||
      options.imageUrl // the pool is text only
    ) {
      throw error
    }
    if (isAIQuotaGuardOn()) await claimAgentCall(options.userId, options.agentType, options.requestId)
    else if (!isAIAvailable()) await assertAgentAllowed(options.userId, options.agentType)

    const context = options.additionalContext ? asData('kontekst', options.additionalContext) : ''
    const result = await callLLM([{ role: 'user', content: withData(options.userMessage, context) }], {
      systemPrompt: [options.systemPromptOverride ?? POOL_SYSTEM_PROMPT, context && DATA_NOTICE].filter(Boolean).join('\n\n'),
      signal: options.abortSignal,
    })

    // Count pooled calls against the same daily quota as executeAgent.
    const { error: logError } = await (supabaseAdmin as any).from('ai_usage_logs').insert({
      user_id: options.userId,
      agent_type: mapLegacyAgentType(options.agentType),
      tokens_input: result.usage.inputTokens,
      tokens_output: result.usage.outputTokens,
      cost_usd: result.costUsd,
      model_used: result.model,
      tool_calls_count: 0,
    })
    if (logError) console.warn('[concierge] pool usage log failed:', logError.code ?? 'unknown')

    return { response: result.content }
  }
}
