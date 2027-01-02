import { NextRequest, NextResponse } from 'next/server'
import { getRedis } from '@/lib/cache/redis-client'
import { supabaseAdmin } from '@/lib/supabase-admin'
import {
  AIQuotaExhaustedError,
  aiLimitResponse,
  claimFixedWindow,
  isAIQuotaGuardOn,
  nextUtcMidnight,
  noClaim,
  type AIClaim,
} from './ai-quota'
import { RateLimiter, getIdentifier, hashAddress } from './rate-limiter'

/**
 * Pre-configured rate limiters for different API endpoints
 * These are singleton instances that can be imported and used in route handlers
 */

// Authentication endpoints (login, register, password reset)
export const authLimiter = new RateLimiter(
  15 * 60 * 1000, // 15 minutes
  10,             // 10 requests
  'auth'
)

// Inquiry creation (prevent spam)
export const inquiryLimiter = new RateLimiter(
  60 * 60 * 1000, // 1 hour
  5,              // 5 requests
  'inquiry'
)

// Offer submission
export const offerLimiter = new RateLimiter(
  60 * 60 * 1000, // 1 hour
  20,             // 20 requests
  'offer'
)

// General API calls
export const apiLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  100,            // 100 requests
  'api'
)

// File uploads
export const uploadLimiter = new RateLimiter(
  60 * 60 * 1000, // 1 hour
  20,             // 20 requests
  'upload'
)

// Search/listing endpoints
export const searchLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  60,             // 60 requests
  'search'
)

// AI/ML endpoints (per-endpoint)
export const aiLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  30,             // 30 requests
  'ai'
)

// Global AI rate limiter for unauthenticated users (IP-based)
export const aiGuestLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  20,             // 20 requests per minute for guests
  'ai-guest'
)

// Global AI rate limiter for authenticated users
export const aiAuthLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  100,            // 100 requests per minute for authenticated users
  'ai-auth'
)

// AI endpoints that do not count towards the daily agent quota
export const aiDailyLimiter = new RateLimiter(
  24 * 60 * 60 * 1000, // 24 hours
  50,                  // 50 requests per user and endpoint
  'ai-daily'
)

// AI replies for guests, per IP address and UTC day (see withinGuestDailyLimit)
// TODO: also limit guests per session (e.g. 10); needs a session id, which guests do not have yet.
export const aiGuestDailyLimiter = new RateLimiter(
  24 * 60 * 60 * 1000, // 24 hours
  20,                  // 20 messages
  'ai-guest-daily'
)

// Payment/checkout endpoints
export const paymentLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  10,             // 10 requests
  'payment'
)

// Webhook processing
export const webhookLimiter = new RateLimiter(
  60 * 1000,      // 1 minute
  1000,           // High limit for webhook delivery
  'webhook'
)

// Bid/quote submission
export const bidLimiter = new RateLimiter(
  60 * 60 * 1000, // 1 hour
  50,             // 50 requests
  'bid'
)

// Email operations (password reset, verification, etc)
export const emailLimiter = new RateLimiter(
  60 * 60 * 1000, // 1 hour
  5,              // 5 requests
  'email'
)

// Export all limiters as a registry for easier management
export const RATE_LIMITERS = {
  auth: authLimiter,
  inquiry: inquiryLimiter,
  offer: offerLimiter,
  api: apiLimiter,
  upload: uploadLimiter,
  search: searchLimiter,
  ai: aiLimiter,
  aiGuest: aiGuestLimiter,
  aiAuth: aiAuthLimiter,
  aiDaily: aiDailyLimiter,
  aiGuestDaily: aiGuestDailyLimiter,
  payment: paymentLimiter,
  webhook: webhookLimiter,
  bid: bidLimiter,
  email: emailLimiter,
} as const

/**
 * Check global AI rate limit for a request.
 * Uses different limits for guest (IP-based) vs authenticated users.
 * Returns null if allowed, or a 429 NextResponse if rate-limited (503 if AI_QUOTA_GUARD_ENABLED
 * and the limit cannot be checked).
 *
 * Accepts both NextRequest and plain Request (some routes use Request).
 */
export async function checkAIRateLimit(
  request: NextRequest | Request,
  userId?: string | null
): Promise<NextResponse | null> {
  const limiter = userId ? aiAuthLimiter : aiGuestLimiter

  const forwarded = request.headers.get('x-forwarded-for')
  const realIp = request.headers.get('x-real-ip')
  let identifier: string
  if (userId) {
    identifier = `user:${userId}`
  } else if (forwarded) {
    identifier = `ip:${hashAddress(forwarded.split(',')[0].trim())}`
  } else if (realIp) {
    identifier = `ip:${hashAddress(realIp)}`
  } else {
    identifier = 'ip:anonymous'
  }

  let result: Awaited<ReturnType<RateLimiter['check']>>
  if (isAIQuotaGuardOn()) {
    try {
      const { allowed, used, resetAt } = await limiter.claim(identifier)
      const { limit } = limiter.getStats()
      result = { allowed, limit, resetAt, remaining: Math.max(0, limit - used) }
    } catch (error) {
      const refused = aiLimitResponse(error)
      if (refused) return refused
      throw error
    }
  } else {
    result = await limiter.check(identifier)
  }

  if (!result.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Preveč zahtevkov. Poskusite ponovno čez minuto.',
        canonical_error: {
          code: 'RATE_LIMITED',
          message: 'Too many AI requests',
          details: {
            limit: result.limit,
            remaining: result.remaining,
            resetAt: new Date(result.resetAt).toISOString(),
          },
        },
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(Math.ceil((result.resetAt - Date.now()) / 1000)),
          'X-RateLimit-Limit': String(result.limit),
          'X-RateLimit-Remaining': String(result.remaining),
        },
      }
    )
  }

  return null
}

/** True while the user is within the daily limit of this endpoint. Counts the request. */
export async function withinDailyAILimit(userId: string, endpoint: string): Promise<boolean> {
  if (isAIQuotaGuardOn()) return (await aiDailyLimiter.claim(`${endpoint}:user:${userId}`)).allowed
  return (await aiDailyLimiter.check(`${endpoint}:user:${userId}`)).allowed
}

/**
 * The same daily limit for endpoints that had none. Only with AI_QUOTA_GUARD_ENABLED.
 * @throws AIQuotaExhaustedError | AIQuotaUnavailableError
 */
export async function claimEndpointCall(userId: string, endpoint: string): Promise<AIClaim> {
  if (!isAIQuotaGuardOn()) return noClaim()
  const claim = await aiDailyLimiter.claim(`${endpoint}:user:${userId}`)
  if (!claim.allowed) throw new AIQuotaExhaustedError(claim.resetAt)
  return claim
}

/** Seconds until the daily limits reset, at midnight UTC. */
export function secondsToUtcMidnight(now = new Date()): number {
  return Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000)
}

/** True while this IP address has guest AI messages left today (UTC). Counts the request. */
export async function withinGuestDailyLimit(request: NextRequest, requestId?: string): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10)
  const visitor = hashAddress(`${day}:${getIdentifier(request)}`)
  // The day in the key starts a new count at midnight UTC.
  const identifier = `${day}:${visitor}`

  if (isAIQuotaGuardOn()) {
    const { limit } = aiGuestDailyLimiter.getStats()
    return (await claimFixedWindow(`aiq:guest:${identifier}`, { limit, endsAt: nextUtcMidnight(), requestId })).allowed
  }

  const redis = getRedis()
  if (redis) {
    try {
      // RateLimiter counts and adds in separate steps, so concurrent requests could
      // pass the limit together. INCR gives every request its own number.
      const key = `rl:ai-guest-daily-count:${identifier}`
      const [count] = (await redis.pipeline().incr(key).expire(key, 24 * 60 * 60).exec()) as [number, number]
      return count <= aiGuestDailyLimiter.getStats().limit
    } catch (error) {
      console.warn('[guest-daily-limit] Redis error, using the limiter instead:', error)
    }
  }

  return (await aiGuestDailyLimiter.check(identifier)).allowed
}

/** All guest AI calls together, per UTC day */
export const GUEST_DAILY_BUDGET_USD = 5
/** Per UTC month, only with AI_BUDGET_MODE=enforce (docs/AI_BUDGETS.md) */
export const GUEST_MONTHLY_BUDGET_USD = 20

/**
 * Reserves the highest possible cost of a guest call before it is made. The
 * database decides, so concurrent requests cannot exceed the budget together.
 * If it cannot be reached the answer is 'unavailable': no call without a budget.
 */
export async function reserveGuestBudget(call: {
  requestId: string
  maxCostUsd: number
  model: string
  intent: string
}): Promise<'reserved' | 'day' | 'month' | 'unavailable'> {
  try {
    const args = {
      p_request_id: call.requestId,
      p_max_cost: call.maxCostUsd,
      p_daily_limit: GUEST_DAILY_BUDGET_USD,
      p_model: call.model,
      p_intent: call.intent,
    }
    if (process.env.AI_BUDGET_MODE === 'enforce') {
      // Exists only after migrations_after_release/20261230150000_ai_guest_monthly_budget.sql
      const { data, error } = await supabaseAdmin.rpc('reserve_guest_budget_monthly' as never, { ...args, p_monthly_limit: GUEST_MONTHLY_BUDGET_USD } as never)
      if (error) throw new Error((error as { message: string }).message)
      const result: unknown = data
      if (result === 'reserved' || result === 'day' || result === 'month') return result
      throw new Error('unexpected answer')
    }
    const { data, error } = await supabaseAdmin.rpc('reserve_guest_budget', args)
    if (error) throw new Error(error.message)
    return data === true ? 'reserved' : 'day'
  } catch (error) {
    console.error('[guest-budget] Reservation failed:', error instanceof Error ? error.message : error)
    return 'unavailable'
  }
}

/** Replaces the reservation with the actual cost. If it fails the reservation stays until midnight UTC. */
export async function settleGuestBudget(requestId: string, costUsd: number): Promise<void> {
  try {
    const { error } = await supabaseAdmin.rpc('settle_guest_budget', { p_request_id: requestId, p_actual_cost: costUsd })
    if (error) throw new Error(error.message)
  } catch (error) {
    console.error('[guest-budget] Settling failed:', error instanceof Error ? error.message : error)
  }
}
