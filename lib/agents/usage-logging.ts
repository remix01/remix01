import { emitAITelemetry } from '@/lib/ai/telemetry'
import { supabaseAdmin } from '@/lib/supabase-admin'

export type LogAgentUsageParams = {
  userId: string
  modelUsed: string
  tokensInput: number
  tokensOutput: number
  costUsd: number
  responseCached: boolean
  agentType?: string
  messageHash?: string | null
  userMessage?: string
  responseTimeMs?: number
  messagePreviewLimit?: number
  requestId?: string
  endpoint?: string
}

export async function logAgentUsage(params: LogAgentUsageParams): Promise<void> {
  await emitAITelemetry({
    userId: params.userId,
    modelUsed: params.modelUsed,
    tokensInput: params.tokensInput,
    tokensOutput: params.tokensOutput,
    costUsd: params.costUsd,
    cached: params.responseCached,
    agentType: params.agentType,
    userMessage: params.userMessage,
    responseTimeMs: params.responseTimeMs,
    messagePreviewLimit: params.messagePreviewLimit,
  })
}

/**
 * Fire-and-forget wrapper — logging failure never breaks the user response.
 */
export function safeLogAgentUsage(params: LogAgentUsageParams): void {
  logAgentUsage(params).catch((err) => {
    console.error(
      `[safeLogAgentUsage] failed for ${params.endpoint ?? params.agentType ?? 'unknown'}:`,
      err instanceof Error ? err.message : err
    )
  })
}

/**
 * Adds a call to the daily cost summary. Never throws: the AI call is already paid.
 * (A Supabase query has no .catch(), so it must be awaited inside try.)
 */
export async function recordAgentCost(
  userId: string, agentType: string, tokensIn: number, tokensOut: number, costUsd: number,
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.rpc('upsert_agent_cost_summary', {
      p_user_id: userId, p_agent_type: agentType,
      p_tokens_in: tokensIn, p_tokens_out: tokensOut, p_cost_usd: costUsd,
    })
    if (error) throw error
  } catch (error) {
    console.error(`[agent/${agentType}] cost summary:`, error)
  }
}
