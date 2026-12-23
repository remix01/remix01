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
  return async (messages, { systemPrompt, maxTokens, temperature }) => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''
    const model = provider === 'anthropic' ? selectModel(lastUser).modelId : undefined
    const result = await chat(messages, { provider, model, systemPrompt, maxTokens, temperature })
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
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * Tries providers in LLM_PROVIDER_ORDER, moving on after an error, timeout or
 * empty answer. Unknown and unconfigured providers are skipped.
 * @throws LLMPoolError when none succeeds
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
    try {
      const result = await withTimeout(provider.call(messages, options), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      if (!result.content.trim()) throw new Error('empty response')
      return result
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown'
      failures.push({ provider: name, reason })
      console.warn(`[llm/pool] ${name} failed, trying next`)
    }
  }

  throw new LLMPoolError(failures)
}
