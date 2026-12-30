import type Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'crypto'
import { after } from 'next/server'
import { CLAUDE_COSTS, CLAUDE_HAIKU } from '@/lib/ai/models'
import { isRouterOn, routeMessage } from '@/lib/llm/router'
import { AIQuotaExhaustedError, AIQuotaUnavailableError, isUnbilled, nextUtcMidnight, nextUtcMonth } from '@/lib/rate-limit/ai-quota'
import { supabaseAdmin } from '@/lib/supabase-admin'

/**
 * Cost limits in USD for signed-in users, admins and automatic jobs (docs/AI_BUDGETS.md).
 *
 * AI_BUDGET_MODE
 *   off      nothing happens (default)
 *   measure  every call is recorded, and marked if it would go over a limit. Nobody is refused,
 *            and a failure of the record never reaches the user.
 *   enforce  a call over a limit is refused (429); a limit that cannot be checked is 503.
 *
 * The highest possible cost is reserved before the call and replaced by the actual cost after it.
 * If the outcome is unclear the reservation stays: it counts until the day and the month end.
 */
export type BudgetMode = 'off' | 'measure' | 'enforce'
export function budgetMode(): BudgetMode {
  const mode = process.env.AI_BUDGET_MODE
  return mode === 'measure' || mode === 'enforce' ? mode : 'off'
}

interface Limits {
  day?: number
  month?: number
  /** Calls per day */
  calls?: number
}

/** Per user, all AI calls together. Enterprise has no monthly amount: it is set by contract. */
export const USER_LIMITS_USD: Record<string, Limits> = {
  start: { day: 0.5, month: 3 },
  pro: { day: 2.5, month: 12 },
  elite: { day: 6, month: 30 },
  enterprise: { day: 10 },
}
/** All signed-in users together */
export const ALL_USERS_LIMITS_USD: Limits = { day: 25, month: 250 }
/** All admin and automatic calls together */
export const SYSTEM_LIMITS_USD: Limits = { day: 2, month: 20 }

/** Calls per day. With an admin id the limit is per admin. */
export const JOB_LIMITS = {
  'admin-briefing': 50,
  'admin-seo-insights': 50,
  'admin-dispute-analysis': 50,
  'seo-pages': 20,
  'test-anthropic': 10,
  'lead-evaluation': 100,
  'embedding-backfill': 10,
  // Nothing creates these jobs today. They need an approval of their own.
  'queued-agent': 0,
} as const

/** Who pays for a call */
export type Payer = { userId: string } | { job: keyof typeof JOB_LIMITS; adminId?: string }

/** USD per 1M tokens. A model that is not listed counts as the most expensive one. */
const PRICES: Record<string, { input: number; output: number }> = {
  ...CLAUDE_COSTS,
  'claude-haiku-4-5-20251001': { input: 1, output: 5 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-opus-4-8': { input: 5, output: 25 },
  // Up to 272,000 tokens in a prompt; the routes stay far below
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gemini-1.5-flash': { input: 0.075, output: 0.3 },
  'gemini-1.5-pro': { input: 1.25, output: 5 },
}

export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const price = PRICES[model] ?? { input: 5, output: 25 }
  const longPrompt = model === CLAUDE_HAIKU && tokensIn > 100_000 ? 5 : 1
  return ((tokensIn * price.input + tokensOut * price.output) * longPrompt) / 1_000_000
}

const OVERHEAD_TOKENS = 1000 // what the provider adds to a request
const IMAGE_TOKENS = 5000

/** The most a request can cost. A token is at least one byte; an image is counted by itself, not by its bytes. */
export function maxCostUsd(model: string, request: unknown, maxTokensOut: number, attempts = 1): number {
  let images = 0
  const text = JSON.stringify(request, (_key, value) => {
    if (value?.type !== 'image') return value
    images++
    return 'image'
  }) ?? ''
  return costUsd(model, Buffer.byteLength(text) + OVERHEAD_TOKENS + images * IMAGE_TOKENS, maxTokensOut) * attempts
}

const TIMEOUT_MS = 2_000
const inTime = <T>(work: PromiseLike<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    Promise.resolve(work),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS) }),
  ]).finally(() => clearTimeout(timer))
}

// These functions exist only after migrations_after_release/20261230140000_ai_budgets.sql
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>
async function call(fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await inTime((supabaseAdmin.rpc as unknown as Rpc).call(supabaseAdmin, fn, args))
  if (error) throw new Error(error.message)
  return data
}

function reservation(payer: Payer, model: string, maxCost: number, enforce: boolean) {
  const limits = 'userId' in payer
    ? [{ scope: 'users', ...ALL_USERS_LIMITS_USD }]
    : [
        { scope: 'system', ...SYSTEM_LIMITS_USD },
        { scope: ['job', payer.job, ...(payer.adminId ? [payer.adminId] : [])].join(':'), calls: JOB_LIMITS[payer.job] },
      ]
  return {
    p_max_cost: Math.ceil(maxCost * 1e6) / 1e6,
    p_limits: limits,
    p_enforce: enforce,
    p_model: model,
    ...('userId' in payer ? { p_user_id: payer.userId, p_tier_limits: USER_LIMITS_USD } : {}),
  }
}

export interface Reservation {
  /** Replaces the reservation with the actual cost. Never throws: the call is already paid. */
  settle: (actualUsd: number) => Promise<void>
}

/**
 * Reserves the highest possible cost before a paid call.
 * @throws AIQuotaExhaustedError | AIQuotaUnavailableError only in the mode 'enforce'
 */
export async function reserveBudget(payer: Payer, request: { model: string; maxCostUsd: number }): Promise<Reservation> {
  const mode = budgetMode()
  if (mode === 'off') return { settle: async () => {} }

  const requestId = randomUUID()
  const reserving = call('reserve_ai_budget', {
    p_request_id: requestId,
    ...reservation(payer, request.model, request.maxCostUsd, mode === 'enforce'),
  }).then((over) => {
    if (over) console.warn(`[ai-budget] ${mode === 'enforce' ? 'Refused' : 'Would refuse'}: ${String(over).replace(/[0-9a-f-]{36}/g, '…')}`)
    return over as string | null
  })

  if (mode === 'enforce') {
    let over: string | null
    try {
      over = await reserving
    } catch (error) {
      console.error('[ai-budget] Reservation failed:', error instanceof Error ? error.message : error)
      throw new AIQuotaUnavailableError('the budget could not be checked')
    }
    if (over) {
      const now = new Date()
      throw over.endsWith('/month')
        ? new AIQuotaExhaustedError(nextUtcMonth(now), 'month')
        : new AIQuotaExhaustedError(nextUtcMidnight(now))
    }
  }
  // While measuring, nobody waits for the record and a failure is only logged.
  const recorded = reserving.then(() => true, (error) => {
    console.error('[ai-budget] Reservation failed:', error instanceof Error ? error.message : error)
    return false
  })

  await inBackground(recorded, mode)

  return {
    settle: (actualUsd) =>
      inBackground(
        recorded
          .then((done) => (done ? call('settle_ai_budget', { p_request_id: requestId, p_actual_cost: Math.round(actualUsd * 1e6) / 1e6 }) : null))
          .catch((error) => console.error('[ai-budget] Settling failed:', error instanceof Error ? error.message : error)),
        mode
      ),
  }
}

/** While measuring, the work ends after the answer has left; the platform keeps the function alive for it. */
async function inBackground(work: Promise<unknown>, mode: BudgetMode): Promise<void> {
  if (mode === 'measure') {
    try {
      return after(() => work)
    } catch {
      // Not inside a request, for example in a test or a script
    }
  }
  await work
}

/** Runs a paid call within the budget. `actual` reads the cost from the answer; null leaves the full reservation. */
export async function withBudget<T>(
  payer: Payer,
  request: { model: string; maxCostUsd: number; mayHaveRetried?: boolean },
  run: () => PromiseLike<T>,
  actual: (answer: T) => number | null
): Promise<T> {
  const reserved = await reserveBudget(payer, request)
  let answer: T
  try {
    answer = await run()
  } catch (error) {
    if (isUnbilled(error, { mayHaveRetried: request.mayHaveRetried ?? true })) await reserved.settle(0)
    throw error
  }
  const cost = actual(answer)
  if (cost !== null) await reserved.settle(cost)
  return answer
}

const SDK_RETRIES = 2 // the default of the Anthropic SDK

/** `client.messages.create` within the budget of the payer. With LLM_ROUTER_ENABLED another provider can step in for a user. */
export function paidBy(payer: Payer, client: Pick<Anthropic, 'messages'> & { maxRetries?: number }) {
  const run = (params: Anthropic.MessageCreateParamsNonStreaming, model: string, attempts: number, call: () => Promise<Anthropic.Message>) =>
    withBudget(
      payer,
      { model, maxCostUsd: maxCostUsd(model, params, params.max_tokens, attempts), mayHaveRetried: attempts > 1 },
      call,
      ({ usage }) => costUsd(model, usage.input_tokens, usage.output_tokens)
    )
  return {
    messages: {
      create: (params: Anthropic.MessageCreateParamsNonStreaming, options?: Anthropic.RequestOptions): Promise<Anthropic.Message> => {
        const claude = (options?: Anthropic.RequestOptions) =>
          run(params, params.model, (options?.maxRetries ?? client.maxRetries ?? SDK_RETRIES) + 1, async () =>
            options ? client.messages.create(params, options) : client.messages.create(params))
        // A job repeats by itself, and its decisions should not depend on who happens to answer.
        if (!isRouterOn() || !('userId' in payer)) return claude(options)
        return routeMessage(params, options, {
          claude,
          paid: (model, call) => run(params, model, 1, call),
          isRefused: (error) => error instanceof AIQuotaExhaustedError || error instanceof AIQuotaUnavailableError,
        })
      },
    },
  }
}
