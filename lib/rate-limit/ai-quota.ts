import Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'crypto'
import { NextResponse } from 'next/server'
import { getRedis } from '@/lib/cache/redis-client'

/**
 * Strict quotas for paid AI calls (AI_QUOTA_GUARD_ENABLED). One Lua script decides and
 * counts in a single step, so parallel requests cannot pass a limit together. Without an
 * answer from Redis there is no AI call: nothing here falls back to memory.
 *
 * A request is counted under its id. Repeating the command, which the Redis client does by
 * itself after a network error, finds the id and does not count again.
 */
export const isAIQuotaGuardOn = () => process.env.AI_QUOTA_GUARD_ENABLED === 'true'

/** The quota could not be checked (HTTP 503). */
export class AIQuotaUnavailableError extends Error {
  constructor(reason: string) {
    super(`AI quota could not be checked: ${reason}`)
    this.name = 'AIQuotaUnavailableError'
  }
}

/** The quota, or the budget in lib/ai/budget.ts, is used up (HTTP 429). */
export class AIQuotaExhaustedError extends Error {
  constructor(public readonly resetAt: number, public readonly period: 'day' | 'month' = 'day') {
    super('AI quota is used up')
    this.name = 'AIQuotaExhaustedError'
  }
}

/** Another provider than Claude refused the call before it ran. */
export class UnbilledError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message)
    this.name = 'UnbilledError'
  }
}

/** A place in a quota, taken before the AI call. */
export interface AIClaim {
  allowed: boolean
  used: number
  /** Unix time in ms */
  resetAt: number
  /** Gives the place back. Only when it is certain that the AI call cost nothing. */
  release: () => Promise<void>
  /** Runs the AI call. The place is given back if the provider refused it before running it. */
  spend: <T>(call: () => Promise<T>) => Promise<T>
}

/**
 * Fixed window. KEYS: hash with the count `n` and one field per request.
 * ARGV: request id, limit (-1: none), count known to the database, ms until the window ends.
 * The database count matters after Redis lost its data. The expiry is set once, with the first request.
 */
const FIXED_WINDOW = `
local n = tonumber(redis.call('HGET', KEYS[1], 'n') or '0')
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then
  return {1, n, redis.call('PTTL', KEYS[1])}
end
n = math.max(n, tonumber(ARGV[3]))
local limit = tonumber(ARGV[2])
if limit >= 0 and n >= limit then
  return {0, n, redis.call('PTTL', KEYS[1])}
end
n = n + 1
redis.call('HSET', KEYS[1], 'n', n, ARGV[1], 1)
if redis.call('PTTL', KEYS[1]) < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[4])
end
return {1, n, redis.call('PTTL', KEYS[1])}`

const RELEASE_FIXED = `
if redis.call('HDEL', KEYS[1], ARGV[1]) == 1 then
  return redis.call('HINCRBY', KEYS[1], 'n', -1)
end
return 0`

/**
 * Sliding window over the sorted set that RateLimiter also uses, so both count the same requests.
 * ARGV: request id, limit, now, window in ms. Every entry leaves after its own window. The key
 * expires with its newest entry, so only an accepted request moves the expiry.
 */
const SLIDING_WINDOW = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[3] - ARGV[4])
local n = redis.call('ZCARD', KEYS[1])
local known = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not known and n < tonumber(ARGV[2]) then
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
  redis.call('PEXPIRE', KEYS[1], ARGV[4])
  known = true
  n = n + 1
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {known and 1 or 0, n, tonumber(oldest[2] or ARGV[3]) + ARGV[4] - ARGV[3]}`

const RELEASE_SLIDING = `return redis.call('ZREM', KEYS[1], ARGV[1])`

const REDIS_TIMEOUT_MS = 2_000

async function claim(script: string, releaseScript: string, key: string, requestId: string, args: Array<string | number>): Promise<AIClaim> {
  const redis = getRedis()
  if (!redis) throw new AIQuotaUnavailableError('Redis is not configured')

  const field = `r:${requestId}`
  const release = async () => {
    try {
      await redis.eval(releaseScript, [key], [field])
    } catch {
      // The place stays taken until the window ends.
      console.warn('[ai-quota] A place could not be given back')
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const answer = redis.eval(script, [key], [field, ...args]) as Promise<[number, number, number]>
  try {
    const [allowed, used, resetMs] = await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), REDIS_TIMEOUT_MS)
      }),
    ])
    return {
      allowed: allowed === 1,
      used,
      resetAt: Date.now() + Math.max(0, resetMs),
      release,
      spend: async (call) => {
        try {
          return await call()
        } catch (error) {
          if (isUnbilled(error, { mayHaveRetried: true })) await release()
          throw error
        }
      },
    }
  } catch (error) {
    // The request ends here without an AI call, so a late answer must not keep the place.
    void answer.then(([allowed]) => (allowed === 1 ? release() : undefined), () => {})
    throw new AIQuotaUnavailableError(error instanceof Error && error.message === 'timeout' ? 'Redis timeout' : 'Redis error')
  } finally {
    clearTimeout(timer)
  }
}

/** Takes a place in a window that starts with the first request and ends at `endsAt`. */
export const claimFixedWindow = (
  key: string,
  { limit, known = 0, endsAt, requestId = randomUUID() }: { limit: number; known?: number; endsAt: number; requestId?: string }
) =>
  claim(FIXED_WINDOW, RELEASE_FIXED, key, requestId, [
    Number.isFinite(limit) ? limit : -1,
    known,
    Math.max(1000, Math.ceil(endsAt - Date.now())),
  ])

/** Takes a place in the last `windowMs`. */
export const claimSlidingWindow = (
  key: string,
  { limit, windowMs, requestId = randomUUID() }: { limit: number; windowMs: number; requestId?: string }
) => claim(SLIDING_WINDOW, RELEASE_SLIDING, key, requestId, [limit, Date.now(), windowMs])

/** The answer while the guard is off: nothing is counted here. */
export const noClaim = (used = 0): AIClaim => ({
  allowed: true,
  used,
  resetAt: 0,
  release: async () => {},
  spend: (call) => call(),
})

/** Next midnight UTC, Unix time in ms */
export function nextUtcMidnight(now = new Date()): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
}

/** The first of the next month UTC, Unix time in ms */
export function nextUtcMonth(now = new Date()): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
}

const knownBilling = new WeakMap<Error, 'paid' | 'unbilled'>()

/**
 * For a caller that made every attempt itself and so knows what the error alone does not show: whether
 * any attempt for this question may have been billed. The error stays what it is for the routes.
 */
export function markBilling<T>(error: T, billing: 'paid' | 'unbilled'): T {
  if (error instanceof Error) knownBilling.set(error, billing)
  return error
}

/**
 * True when the provider certainly did not run (and bill) the call. A timeout, a dropped
 * connection and a server error prove nothing. When the SDK repeats calls by itself, a refusal
 * for overload may follow an attempt that did run.
 */
export function isUnbilled(error: unknown, { mayHaveRetried = false } = {}): boolean {
  const known = error instanceof Error ? knownBilling.get(error) : undefined
  if (known) return known === 'unbilled'
  if (error instanceof UnbilledError) return true
  if (error instanceof AIQuotaExhaustedError || error instanceof AIQuotaUnavailableError) return true // never sent
  if (!(error instanceof Anthropic.APIError) || error.status === undefined) return false
  return [400, 401, 403, 404, 413, 422, ...(mayHaveRetried ? [] : [429, 529])].includes(error.status)
}

const refusal = (status: number, code: string, message: string, retryAfter: number) =>
  NextResponse.json(
    { ok: false, success: false, error: message, code, canonical_error: { code, message } },
    { status, headers: { 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))), 'Cache-Control': 'private, no-store' } }
  )

/** 429 for a used-up quota, 503 for one that could not be checked, null for any other error. */
export function aiLimitResponse(error: unknown): NextResponse | null {
  if (!(error instanceof Error)) return null
  if (error instanceof AIQuotaUnavailableError) {
    console.error('[ai-quota]', error.message)
    return refusal(503, 'AI_UNAVAILABLE', 'AI pomočnik trenutno ni na voljo. Poskusite znova čez nekaj minut.', 30)
  }
  if (error instanceof AIQuotaExhaustedError) {
    const message = error.period === 'month'
      ? 'Mesečna omejitev AI pomočnika je dosežena. Znova bo na voljo prvega v mesecu.'
      : 'Dnevna omejitev je dosežena. Poskusite jutri.'
    return refusal(429, 'LIMIT_REACHED', message, (error.resetAt - Date.now()) / 1000)
  }
  // By name: the orchestrator, which defines it, imports this file.
  if (isAIQuotaGuardOn() && error.name === 'QuotaExceededError') {
    return refusal(429, 'LIMIT_REACHED', 'Dnevna omejitev je dosežena. Poskusite jutri.', (nextUtcMidnight() - Date.now()) / 1000)
  }
  return null
}
