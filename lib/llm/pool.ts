import { chat, type ChatMessage } from '@/lib/ai/providers'
import { hasAnthropicAI, hasGemini, hasOpenAI } from '@/lib/env'
import { selectModel } from '@/lib/model-router'

export type PoolProvider = 'anthropic' | 'openai' | 'gemini' | 'ollama'

export interface PoolOptions {
  systemPrompt?: string
  maxTokens?: number
  temperature?: number
  /** Per-provider budget. */
  timeoutMs?: number
  /** Cancels the running request and stops the pool. Providers get their own per-attempt signal here. */
  signal?: AbortSignal
}

export interface PoolResult {
  content: string
  provider: PoolProvider
  model: string
  usage: { inputTokens: number; outputTokens: number }
  costUsd: number
}

export type ProviderCall = (messages: ChatMessage[], options: PoolOptions) => Promise<PoolResult>
export type ProviderMap = Partial<Record<PoolProvider, { available: () => boolean; call: ProviderCall }>>

export class LLMPoolError extends Error {
  constructor(public readonly failures: Array<{ provider: string; reason: string }>) {
    super(`All LLM providers failed: ${failures.map((f) => `${f.provider} (${f.reason})`).join(', ') || 'none configured'}`)
    this.name = 'LLMPoolError'
  }
}

const DEFAULT_ORDER = 'anthropic,openai'
const DEFAULT_TIMEOUT_MS = 10_000

function viaExistingClient(provider: 'anthropic' | 'openai' | 'gemini'): ProviderCall {
  return async (messages, { systemPrompt, maxTokens, temperature, signal }) => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''
    const model = provider === 'anthropic' ? selectModel(lastUser).modelId : undefined
    const result = await chat(messages, { provider, model, systemPrompt, maxTokens, temperature, signal })
    return { ...result, provider }
  }
}

const callOllama: ProviderCall = async (messages, options) => {
  const model = process.env.OLLAMA_MODEL || 'llama3.1'
  const response = await fetch(`${process.env.OLLAMA_BASE_URL?.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      messages: options.systemPrompt ? [{ role: 'system', content: options.systemPrompt }, ...messages] : messages,
      options: { num_predict: options.maxTokens ?? 2048, temperature: options.temperature },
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
  anthropic: { available: hasAnthropicAI, call: viaExistingClient('anthropic') },
  openai: { available: hasOpenAI, call: viaExistingClient('openai') },
  gemini: { available: hasGemini, call: viaExistingClient('gemini') },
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
 * Tries providers in LLM_PROVIDER_ORDER, moving on after an error, timeout or
 * empty answer. Unknown and unconfigured providers are skipped.
 * @throws LLMPoolError when none succeeds, or the abort reason when options.signal aborts
 */
export async function callLLM(
  messages: ChatMessage[],
  options: PoolOptions = {},
  providers: ProviderMap = PROVIDERS
): Promise<PoolResult> {
  const order = (process.env.LLM_PROVIDER_ORDER || DEFAULT_ORDER).split(',').map((p) => p.trim().toLowerCase())
  const failures: Array<{ provider: string; reason: string }> = []

  for (const name of new Set(order)) {
    const provider = Object.hasOwn(providers, name) ? providers[name as PoolProvider] : undefined
    if (!provider?.available()) continue
    options.signal?.throwIfAborted()
    try {
      const result = await runAttempt(
        (signal) => provider.call(messages, { ...options, signal }),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        options.signal
      )
      if (!result.content.trim()) throw new Error('empty response')
      return result
    } catch (err) {
      options.signal?.throwIfAborted()
      const reason = err instanceof Error ? err.message : 'unknown'
      failures.push({ provider: name, reason })
      console.warn(`[llm/pool] ${name} failed, trying next`)
    }
  }

  throw new LLMPoolError(failures)
}
