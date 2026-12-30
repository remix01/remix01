import { getRedis } from '@/lib/cache/redis-client'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getAgentDailyLimit, isAgentAccessible, type AIAgentType } from '@/lib/agents/ai-router'
import {
  AIQuotaUnavailableError,
  claimFixedWindow,
  isAIQuotaGuardOn,
  nextUtcMidnight,
  noClaim,
  type AIClaim,
} from '@/lib/rate-limit/ai-quota'
import { isFlagEnabled, type FlagKey } from '@/lib/feature-flags'

const DAILY_RESET_WINDOW_MS = 24 * 60 * 60 * 1000

export type AiUsageProfile = {
  subscription_tier?: string | null
  ai_messages_used_today?: number | null
  ai_messages_reset_at?: string | null
}

export async function loadAiUsageProfile(userId: string): Promise<AiUsageProfile | null> {
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('subscription_tier, ai_messages_used_today, ai_messages_reset_at')
    .eq('id', userId)
    .maybeSingle()

  // Without the profile the user would count as START with nothing used.
  if (error && isAIQuotaGuardOn()) throw new AIQuotaUnavailableError('the profile could not be read')
  return data
}

export async function normalizeDailyUsageWindow(userId: string, profile: AiUsageProfile | null): Promise<number> {
  const usedToday = profile?.ai_messages_used_today ?? 0
  const resetAt = profile?.ai_messages_reset_at ? new Date(profile.ai_messages_reset_at) : new Date(0)

  if (Date.now() - resetAt.getTime() <= DAILY_RESET_WINDOW_MS) {
    return usedToday
  }

  await supabaseAdmin
    .from('profiles')
    .update({ ai_messages_used_today: 0, ai_messages_reset_at: new Date().toISOString() })
    .eq('id', userId)

  return 0
}

/**
 * 24 hours after the last reset, but at the latest at midnight UTC, when the database job
 * reset-ai-quota starts a new day. Ending early gives nothing away: the count in the profile
 * stays the lower limit.
 */
export function messageWindowEnd(resetAt: string | null | undefined, now = Date.now()): number {
  const startedAt = resetAt ? new Date(resetAt).getTime() : 0
  const running = now - startedAt <= DAILY_RESET_WINDOW_MS
  return Math.min((running ? startedAt : now) + DAILY_RESET_WINDOW_MS, nextUtcMidnight(new Date(now)))
}

const messagesKey = (userId: string) => `aiq:messages:${userId}`

/**
 * Takes one message from the daily window of the profile, in one atomic step
 * (AI_QUOTA_GUARD_ENABLED). Call it right before the AI call. With the flag off it only
 * tells the reply how many were used; the route has already compared the limit.
 */
export async function claimDailyMessage(
  userId: string,
  profile: AiUsageProfile | null,
  usedToday: number,
  dailyLimit: number
): Promise<AIClaim> {
  if (!isAIQuotaGuardOn()) return noClaim(usedToday + 1)

  return claimFixedWindow(messagesKey(userId), {
    limit: dailyLimit,
    known: usedToday,
    endsAt: messageWindowEnd(profile?.ai_messages_reset_at),
  })
}

/** Call after the usage in the profile is reset: Redis would otherwise keep the higher count. */
export async function resetDailyMessageClaims(userId: string): Promise<void> {
  if (isAIQuotaGuardOn()) await getRedis()?.del(messagesKey(userId))
}

// Agents that require an explicit feature flag in addition to tier gating.
// Flag must be enabled (or FEATURE_<FLAG>=1 env var set) for access to be granted.
const AGENT_GATE_FLAGS: Partial<Record<AIAgentType, FlagKey>> = {
  quote_generator: 'AI_QUOTE_GENERATOR',
  materials_agent: 'AI_MATERIALS_AGENT',
  video_diagnosis: 'VIDEO_DIAGNOSIS',
  job_summary:     'JOB_SUMMARY_AI',
}

export function evaluateAgentTierAccess(agentType: AIAgentType, tier: string) {
  const flagKey = AGENT_GATE_FLAGS[agentType]
  if (flagKey !== undefined) {
    const plan: 'START' | 'PRO' =
      (tier === 'pro' || tier === 'elite' || tier === 'enterprise') ? 'PRO' : 'START'
    if (!isFlagEnabled(flagKey, plan)) {
      return { allowed: false, dailyLimit: 0 }
    }
  }
  return {
    allowed: isAgentAccessible(agentType, tier),
    dailyLimit: getAgentDailyLimit(agentType, tier),
  }
}
