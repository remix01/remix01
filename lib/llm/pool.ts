import { CLAUDE_COSTS, claudeParams, GEMINI_MODEL, OPENAI_MODEL } from '@/lib/ai/models'
import { isAIAvailable } from '@/lib/ai/ai-guard'
import { costUsd } from '@/lib/ai/budget'
import { calculateCost, chat, ModelRefusedError, type ChatMessage } from '@/lib/ai/providers'
import { askOpenAI, fallbackModel, isAccountProblem, isProviderFault, isRouterOn, reportOutcome } from '@/lib/llm/router'
import { isUnbilled } from '@/lib/rate-limit/ai-quota'
import { hasAnthropicAI, hasGemini, hasOpenAI } from '@/lib/env'
import { estimateCost, selectModel } from '@/lib/model-router'

export type PoolProvider = 'anthropic' | 'openai' | 'gemini' | 'ollama'

export interface PoolOptions {
  systemPrompt?: string
  maxTokens?: number
  temperature?: number
  /** Per-provider budget. */
  timeoutMs?: number
  /** Cancels the running request and stops the pool. Providers get their own per-attempt signal here. */
  signal?: AbortSignal
  /** False sends the question on to the next provider, for example when the JSON is not valid. */
  validate?: (content: string) => boolean
  /** Limit for all attempts together, in USD. A provider that could exceed what is left is skipped. */
  maxCostUsd?: number
  /** Receives the total of all attempts, also of those that failed. Stays readable after an abort. */
  spent?: PoolSpending
  /** Providers that were already asked. */
  exclude?: PoolProvider[]
  /** Asked only after all others, wherever it stands in LLM_PROVIDER_ORDER. */
  last?: PoolProvider
}

export interface PoolSpending {
  inputTokens: number
  outputTokens: number
  costUsd: number
}

export interface PoolResult {
  content: string
  provider: PoolProvider
  model: string
  usage: { inputTokens: number; outputTokens: number }
  costUsd: number
  /** The model declined the question. That is final: nobody else is asked. */
  refused?: boolean
}

export type ProviderCall = (messages: ChatMessage[], options: PoolOptions) => Promise<PoolResult>
interface Provider {
  available: () => boolean
  call: ProviderCall
  /** The most that one attempt can cost, in USD. */
  maxCost?: (messages: ChatMessage[], options: PoolOptions) => number
}
export type ProviderMap = Partial<Record<PoolProvider, Provider>>

export class LLMPoolError extends Error {
  constructor(public readonly failures: Array<{ provider: string; reason: string }>) {
    super(`All LLM providers failed: ${failures.map((f) => `${f.provider} (${f.reason})`).join(', ') || 'none configured'}`)
    this.name = 'LLMPoolError'
  }
}

const DEFAULT_ORDER = 'anthropic,openai'
const DEFAULT_TIMEOUT_MS = 10_000

const DEFAULT_MAX_TOKENS = 2048

function viaExistingClient(provider: 'anthropic' | 'openai' | 'gemini'): Pick<Provider, 'call' | 'maxCost'> {
  // The same models that chat() takes by default
  const modelFor = (messages: ChatMessage[]) => {
    if (provider === 'openai') return OPENAI_MODEL
    if (provider === 'gemini') return GEMINI_MODEL
    return selectModel([...messages].reverse().find((m) => m.role === 'user')?.content ?? '').modelId
  }
  return {
    call: async (messages, { systemPrompt, maxTokens, temperature, signal, maxCostUsd }) => {
      // With a cost limit the pool counts one attempt per provider, so Claude must not repeat unseen.
      const maxRetries = maxCostUsd === undefined ? undefined : 0
      const result = await chat(messages, { provider, model: modelFor(messages), systemPrompt, maxTokens, temperature, signal, maxRetries })
      return { ...result, provider }
    },
    maxCost: (messages, { systemPrompt, maxTokens = DEFAULT_MAX_TOKENS }) => {
      const model = modelFor(messages)
      // A token is at least one byte. Claude may also think, which counts as output.
      const input = Buffer.byteLength(JSON.stringify(messages) + (systemPrompt ?? ''))
      const output = model in CLAUDE_COSTS ? claudeParams(model, maxTokens).max_tokens : maxTokens
      return provider === 'anthropic' && !(model in CLAUDE_COSTS)
        ? estimateCost(model, input, output)
        : calculateCost(provider, model, input, output)
    },
  }
}

/** With LLM_ROUTER_ENABLED the pool asks the same OpenAI model as the router. */
const routedOpenAI: Pick<Provider, 'call' | 'maxCost'> = {
  call: async (messages, { systemPrompt, maxTokens = DEFAULT_MAX_TOKENS, signal }) => {
    const model = fallbackModel()
    const answer = await askOpenAI({
      model,
      messages: systemPrompt ? [{ role: 'system', content: systemPrompt }, ...messages] : messages,
      max_completion_tokens: maxTokens,
      reasoning_effort: 'none',
    }, signal)
    const { input_tokens: inputTokens, output_tokens: outputTokens } = answer.usage
    return {
      content: answer.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
      provider: 'openai',
      model,
      usage: { inputTokens, outputTokens },
      costUsd: costUsd(model, inputTokens, outputTokens),
      refused: answer.stop_reason === 'refusal',
    }
  },
  maxCost: (messages, { systemPrompt, maxTokens = DEFAULT_MAX_TOKENS }) =>
    costUsd(fallbackModel(), Buffer.byteLength(JSON.stringify(messages) + (systemPrompt ?? '')), maxTokens),
}
const legacyOpenAI = viaExistingClient('openai')

const callOllama: ProviderCall = async (messages, options) => {
  const model = process.env.OLLAMA_MODEL || 'llama3.1'
  const response = await fetch(`${process.env.OLLAMA_BASE_URL?.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      messages: options.systemPrompt ? [{ role: 'system', content: options.systemPrompt }, ...messages] : messages,
      options: { num_predict: options.maxTokens ?? DEFAULT_MAX_TOKENS, temperature: options.temperature },
    }),
    signal: options.signal,
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const data = await response.json()
  return {
    content: data.message?.content ?? '',
    provider: 'ollama',
    model,
    usage: { inputTokens: data.prompt_eval_count ?? 0, outputTokens: data.eval_count ?? 0 },
    costUsd: 0,
  }
}

const PROVIDERS: ProviderMap = {
  anthropic: { available: hasAnthropicAI, ...viaExistingClient('anthropic') },
  openai: {
    // chat() checks the shared circuit breaker itself, the way of the router does not.
    available: () => hasOpenAI() && (!isRouterOn() || isAIAvailable()),
    call: (...args) => (isRouterOn() ? routedOpenAI : legacyOpenAI).call(...args),
    maxCost: (...args) => (isRouterOn() ? routedOpenAI : legacyOpenAI).maxCost!(...args),
  },
  gemini: { available: hasGemini, ...viaExistingClient('gemini') },
  ollama: { available: () => Boolean(process.env.OLLAMA_BASE_URL), call: callOllama },
}

/**
 * Runs one attempt and cancels its request on timeout or when the caller aborts,
 * so a slow provider does not keep running (and billing) next to its successor.
 * Rejects at once even if the attempt ignores the signal.
 */
async function runAttempt<T>(attempt: (signal: AbortSignal) => Promise<T>, ms: number, caller?: AbortSignal): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`timeout after ${ms}ms`)), ms)
  const onCallerAbort = () => controller.abort(caller?.reason)
  caller?.addEventListener('abort', onCallerAbort, { once: true })
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
      }),
      attempt(controller.signal),
    ])
  } finally {
    clearTimeout(timer)
    caller?.removeEventListener('abort', onCallerAbort)
  }
}

/**
 * Tries providers in LLM_PROVIDER_ORDER, moving on after an error, timeout, empty
 * answer or one that `validate` refuses. Unknown and unconfigured providers are skipped.
 * `signal` limits the time of all attempts together, `maxCostUsd` their cost.
 * @throws LLMPoolError when none succeeds, or the abort reason when options.signal aborts
 */
export async function callLLM(
  messages: ChatMessage[],
  options: PoolOptions = {},
  providers: ProviderMap = PROVIDERS
): Promise<PoolResult> {
  const order = (process.env.LLM_PROVIDER_ORDER || DEFAULT_ORDER).split(',').map((p) => p.trim().toLowerCase())
  if (options.last && order.includes(options.last)) order.push(...order.splice(0).filter((name) => name !== options.last), options.last)
  const failures: Array<{ provider: string; reason: string }> = []
  const spent: PoolSpending = options.spent ?? { inputTokens: 0, outputTokens: 0, costUsd: 0 }

  for (const name of new Set(order)) {
    const provider = Object.hasOwn(providers, name) ? providers[name as PoolProvider] : undefined
    if (!provider?.available() || options.exclude?.includes(name as PoolProvider)) continue
    options.signal?.throwIfAborted()

    const maxCost = options.maxCostUsd === undefined ? 0 : provider.maxCost?.(messages, options) ?? 0
    if (options.maxCostUsd !== undefined && spent.costUsd + maxCost > options.maxCostUsd) {
      failures.push({ provider: name, reason: 'over the cost limit' })
      continue
    }
    // The router and the pool share what they know about a provider. Only a usable answer or a refusal is a success.
    const routed = isRouterOn() && (name === 'anthropic' || name === 'openai') ? name : null
    let answered = false
    let refused = false
    try {
      const result = await runAttempt(
        (signal) => provider.call(messages, { ...options, signal }),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        options.signal
      )
      answered = true
      refused = Boolean(result.refused)
      spent.inputTokens += result.usage.inputTokens
      spent.outputTokens += result.usage.outputTokens
      spent.costUsd += result.costUsd
      if (!result.content.trim()) throw new Error('empty response')
      if (options.validate && !options.validate(result.content)) throw new Error('invalid response')
      if (routed) reportOutcome(routed, true)
      return result
    } catch (err) {
      // A call that was cut off may still be billed, so its full cost is counted.
      // One that the provider surely did not bill costs nothing.
      if (!answered && !isUnbilled(err)) spent.costUsd += maxCost
      options.signal?.throwIfAborted()
      refused ||= isRouterOn() && err instanceof ModelRefusedError
      // A wrong request says nothing about the provider.
      if (routed && (refused || isProviderFault(err))) reportOutcome(routed, refused, isAccountProblem(err))
      const reason = err instanceof Error ? err.message : 'unknown'
      failures.push({ provider: name, reason })
      if (refused) break
      console.warn(`[llm/pool] ${name} failed, trying next`)
    }
  }

  throw new LLMPoolError(failures)
}
