/**
 * Multi-Provider AI Module for LiftGO
 *
 * Intelligent routing between AI providers:
 * - Anthropic (Claude): Primary for chat & vision
 * - OpenAI: Embeddings, fallback chat
 * - Gemini: Cost-effective fallback
 * - Perplexity: Real-time search & research
 */

import { maxCostUsd, paidBy, withBudget, type Payer } from '@/lib/ai/budget'
import { AIQuotaExhaustedError, AIQuotaUnavailableError } from '@/lib/rate-limit/ai-quota'
import Anthropic from '@anthropic-ai/sdk'
import {
  env,
  hasAnthropicAI,
  hasOpenAI,
  hasGemini,
  hasPerplexity,
  type AIProvider,
} from '@/lib/env'
import { AI_TIMEOUT_MS, isAIAvailable } from '@/lib/ai/ai-guard'
import { CLAUDE_COSTS, CLAUDE_SONNET, GEMINI_COSTS, GEMINI_MODEL, OPENAI_COSTS, OPENAI_MODEL, claudeParams, geminiConfig, openaiParams } from '@/lib/ai/models'

// ═══════════════════════════════════════════════════════════════════════════
// Adaptive Provider Tracking
// ═══════════════════════════════════════════════════════════════════════════

interface ProviderStats {
  successes: number
  failures: number
  consecutiveFailures: number
  lastFailureAt: number
  avgLatencyMs: number
  penaltyUntil: number
}

const providerStats: Record<string, ProviderStats> = {}

const BASE_PENALTY_MS = 60_000    // 1 min base
const MAX_PENALTY_MS = 3_600_000  // 1 hour cap

function getProviderStats(provider: string): ProviderStats {
  if (!providerStats[provider]) {
    providerStats[provider] = {
      successes: 0,
      failures: 0,
      consecutiveFailures: 0,
      lastFailureAt: 0,
      avgLatencyMs: 0,
      penaltyUntil: 0,
    }
  }
  return providerStats[provider]
}

function recordProviderSuccess(provider: string, latencyMs: number): void {
  const stats = getProviderStats(provider)
  stats.successes++
  stats.consecutiveFailures = 0
  stats.avgLatencyMs = stats.avgLatencyMs
    ? stats.avgLatencyMs * 0.8 + latencyMs * 0.2
    : latencyMs
}

function recordProviderFailure(provider: string): void {
  const stats = getProviderStats(provider)
  stats.failures++
  stats.consecutiveFailures++
  stats.lastFailureAt = Date.now()
  const penalty = Math.min(
    BASE_PENALTY_MS * Math.pow(2, stats.consecutiveFailures - 1),
    MAX_PENALTY_MS
  )
  stats.penaltyUntil = Date.now() + penalty
}

function isProviderPenalized(provider: string): boolean {
  const stats = getProviderStats(provider)
  return Date.now() < stats.penaltyUntil
}

export function getProviderHealthStatus(): Record<string, ProviderStats> {
  return { ...providerStats }
}

export const _testExports = {
  getProviderStats,
  recordProviderSuccess,
  recordProviderFailure,
  isProviderPenalized,
  providerStats,
}

// Initialize clients lazily
let anthropicClient: Anthropic | null = null
function getAnthropicClient(): Anthropic {
  if (!anthropicClient && hasAnthropicAI()) {
    anthropicClient = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY })
  }
  if (!anthropicClient) throw new Error('Anthropic API key not configured')
  return anthropicClient
}

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface ChatOptions {
  provider?: AIProvider
  model?: string
  maxTokens?: number
  temperature?: number
  systemPrompt?: string
  /** Cancels the underlying request. */
  signal?: AbortSignal
  /** Automatic repeats of Claude. 0 when the caller counts the cost of every attempt itself. */
  maxRetries?: number
  /** Who pays (lib/ai/budget.ts). Left out only when the caller has already reserved the cost. */
  payer?: Payer
}

export interface ChatResult {
  content: string
  provider: AIProvider
  model: string
  usage: {
    inputTokens: number
    outputTokens: number
  }
  costUsd: number
}

export interface SearchOptions {
  provider?: 'perplexity' | 'openai'
  model?: string
  maxTokens?: number
}

export interface SearchResult {
  content: string
  citations?: string[]
  provider: string
  model: string
}

// ═══════════════════════════════════════════════════════════════════════════
// Chat Completions
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Send a chat message using the best available provider.
 * Automatically falls back through providers on failure, tracking success/failure
 * rates to adaptively prefer reliable providers.
 */
export async function chat(
  messages: ChatMessage[],
  options: ChatOptions = {}
): Promise<ChatResult> {
  if (!isAIAvailable()) {
    throw new Error('AI provider unavailable. Try again later.')
  }

  if (options.provider) {
    return chatWithProvider(options.provider, messages, options)
  }

  const providers = selectChatProviderOrder()
  let lastError: Error | null = null

  for (const provider of providers) {
    try {
      const start = Date.now()
      const result = await chatWithProvider(provider, messages, options)
      recordProviderSuccess(provider, Date.now() - start)
      return result
    } catch (err) {
      // Refused by the budget: the provider is not at fault, and another one would cost money too.
      if (err instanceof AIQuotaExhaustedError || err instanceof AIQuotaUnavailableError) throw err
      recordProviderFailure(provider)
      lastError = err instanceof Error ? err : new Error(String(err))
      console.warn(`[providers] ${provider} failed, trying next: ${lastError.message}`)
    }
  }

  throw lastError || new Error('No chat provider available')
}

const DEFAULT_CHAT_MODELS: Partial<Record<AIProvider, string>> = { openai: OPENAI_MODEL, gemini: GEMINI_MODEL }

function chatWithProvider(provider: AIProvider, messages: ChatMessage[], options: ChatOptions): Promise<ChatResult> {
  const { payer, ...rest } = options
  // Claude can be asked several times for one answer; paidBy() counts every attempt.
  if (!payer || provider === 'anthropic') return askProvider(provider, messages, options)
  const model = options.model || DEFAULT_CHAT_MODELS[provider]!
  const maxTokens = options.maxTokens || 2048
  return withBudget(
    payer,
    { model, maxCostUsd: maxCostUsd(model, [messages, options.systemPrompt], maxTokens) },
    () => askProvider(provider, messages, rest),
    (answer) => answer.costUsd
  )
}

async function askProvider(
  provider: AIProvider,
  messages: ChatMessage[],
  options: ChatOptions
): Promise<ChatResult> {
  switch (provider) {
    case 'anthropic':
      return chatWithAnthropic(messages, options)
    case 'openai':
      return chatWithOpenAI(messages, options)
    case 'gemini':
      return chatWithGemini(messages, options)
    default:
      throw new Error(`Unknown provider: ${provider}`)
  }
}

function requestSignal(options: ChatOptions): AbortSignal {
  const timeout = AbortSignal.timeout(AI_TIMEOUT_MS.optional)
  return options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
}

export class ModelRefusedError extends Error {}

/** A refusal is HTTP 200 without an answer; throwing lets the next provider try. */
function assertAnswered(response: Anthropic.Message): void {
  if (response.stop_reason === 'refusal') throw new ModelRefusedError('Anthropic declined the request')
}

async function chatWithAnthropic(
  messages: ChatMessage[],
  options: ChatOptions
): Promise<ChatResult> {
  const client = options.payer ? paidBy(options.payer, getAnthropicClient()) : getAnthropicClient()
  const model = options.model || CLAUDE_SONNET

  // Extract system message if present
  const systemMessage = messages.find((m) => m.role === 'system')
  const chatMessages = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }))

  const response = await client.messages.create({
    ...claudeParams(model, options.maxTokens || 2048, options.temperature),
    system: options.systemPrompt || systemMessage?.content,
    messages: chatMessages,
  }, { signal: options.signal, ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }) })
  assertAnswered(response)

  const content = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

  return {
    content,
    provider: 'anthropic',
    model,
    usage: {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    },
    costUsd: calculateCost('anthropic', model, response.usage.input_tokens, response.usage.output_tokens),
  }
}

async function chatWithOpenAI(
  messages: ChatMessage[],
  options: ChatOptions
): Promise<ChatResult> {
  const model = options.model || OPENAI_MODEL

  const openaiMessages = messages.map((m) => ({
    role: m.role,
    content: m.content,
  }))

  if (options.systemPrompt && !messages.find((m) => m.role === 'system')) {
    openaiMessages.unshift({ role: 'system', content: options.systemPrompt })
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      ...openaiParams(model, options.maxTokens || 2048, options.temperature),
      messages: openaiMessages,
    }),
    signal: requestSignal(options),
  })

  if (!response.ok) {
    throw new Error(`OpenAI API error: ${response.statusText}`)
  }

  const data = await response.json()
  const choice = data.choices[0]

  return {
    content: choice.message.content,
    provider: 'openai',
    model,
    usage: {
      inputTokens: data.usage.prompt_tokens,
      outputTokens: data.usage.completion_tokens,
    },
    costUsd: calculateCost('openai', model, data.usage.prompt_tokens, data.usage.completion_tokens),
  }
}

/** Throws when there is no answer (blocked, or cut off before the first word), so the next provider can try. */
function geminiText(data: { candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> }): string {
  const candidate = data.candidates?.[0]
  const text = (candidate?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('')
  if (!text) throw new Error(`Gemini sent no answer: ${candidate?.finishReason ?? 'blocked'}`)
  return text
}

async function chatWithGemini(
  messages: ChatMessage[],
  options: ChatOptions
): Promise<ChatResult> {
  const model = options.model || GEMINI_MODEL

  // Convert messages to Gemini format
  const geminiMessages = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }))

  const systemInstruction = options.systemPrompt || messages.find((m) => m.role === 'system')?.content

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY! },
      body: JSON.stringify({
        contents: geminiMessages,
        systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
        generationConfig: geminiConfig(model, options.maxTokens || 2048, options.temperature),
      }),
      signal: requestSignal(options),
    }
  )

  if (!response.ok) {
    throw new Error(`Gemini API error: ${response.statusText}`)
  }

  const data = await response.json()
  const content = geminiText(data)
  const { promptTokenCount: inputTokens = 0, candidatesTokenCount = 0, thoughtsTokenCount = 0 } = data.usageMetadata ?? {}
  const outputTokens = candidatesTokenCount + thoughtsTokenCount

  return {
    content,
    provider: 'gemini',
    model,
    usage: { inputTokens, outputTokens },
    costUsd: calculateCost('gemini', model, inputTokens, outputTokens),
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Perplexity Search
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Search and answer using Perplexity's real-time search
 */
export async function search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
  if (!isAIAvailable()) {
    return {
      content: 'AI search trenutno ni na voljo. Poskusite ponovno kasneje.',
      provider: 'none',
      model: 'fallback',
    }
  }
  if (!hasPerplexity()) {
    // Fallback to OpenAI if Perplexity not available
    if (hasOpenAI()) {
      const result = await chatWithOpenAI(
        [{ role: 'user', content: query }],
        { systemPrompt: 'Answer the question concisely with current information.' }
      )
      return {
        content: result.content,
        provider: 'openai',
        model: result.model,
      }
    }
    throw new Error('No search provider available')
  }

  const model = options.model || 'llama-3.1-sonar-small-128k-online'

  const response = await fetch('https://api.perplexity.ai/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.PERPLEXITY_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content: 'Be precise and concise. Provide sources when available.',
        },
        { role: 'user', content: query },
      ],
      max_tokens: options.maxTokens || 1024,
    }),
  })

  if (!response.ok) {
    throw new Error(`Perplexity API error: ${response.statusText}`)
  }

  const data = await response.json()

  return {
    content: data.choices[0].message.content,
    citations: data.citations || [],
    provider: 'perplexity',
    model,
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Vision Analysis
// ═══════════════════════════════════════════════════════════════════════════

export interface VisionOptions {
  provider?: 'anthropic' | 'openai' | 'gemini'
  model?: string
  maxTokens?: number
}

export interface VisionResult {
  analysis: string
  provider: string
  model: string
}

/**
 * Analyze an image using the best available vision model.
 * Falls back through providers on failure with adaptive tracking.
 */
export async function analyzeImageMultiProvider(
  imageUrl: string,
  prompt: string,
  options: VisionOptions = {}
): Promise<VisionResult> {
  if (options.provider) {
    return analyzeWithVisionProvider(options.provider, imageUrl, prompt, options)
  }

  const providers = selectVisionProviderOrder()
  let lastError: Error | null = null

  for (const provider of providers) {
    try {
      const start = Date.now()
      const result = await analyzeWithVisionProvider(provider, imageUrl, prompt, options)
      recordProviderSuccess(provider, Date.now() - start)
      return result
    } catch (err) {
      recordProviderFailure(provider)
      lastError = err instanceof Error ? err : new Error(String(err))
      console.warn(`[providers/vision] ${provider} failed, trying next: ${lastError.message}`)
    }
  }

  throw lastError || new Error('No vision provider available')
}

async function analyzeWithVisionProvider(
  provider: 'anthropic' | 'openai' | 'gemini',
  imageUrl: string,
  prompt: string,
  options: VisionOptions
): Promise<VisionResult> {
  switch (provider) {
    case 'anthropic':
      return analyzeWithAnthropic(imageUrl, prompt, options)
    case 'openai':
      return analyzeWithOpenAI(imageUrl, prompt, options)
    case 'gemini':
      return analyzeWithGemini(imageUrl, prompt, options)
    default:
      throw new Error(`Unknown vision provider: ${provider}`)
  }
}

async function analyzeWithAnthropic(
  imageUrl: string,
  prompt: string,
  options: VisionOptions
): Promise<VisionResult> {
  const client = getAnthropicClient()
  const model = options.model || CLAUDE_SONNET

  const response = await client.messages.create({
    ...claudeParams(model, options.maxTokens || 2048),
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'url', url: imageUrl },
          },
          { type: 'text', text: prompt },
        ],
      },
    ],
  })
  assertAnswered(response)

  const analysis = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

  return { analysis, provider: 'anthropic', model }
}

async function analyzeWithOpenAI(
  imageUrl: string,
  prompt: string,
  options: VisionOptions
): Promise<VisionResult> {
  const model = options.model || OPENAI_MODEL

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      ...openaiParams(model, options.maxTokens || 2048),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: imageUrl } },
          ],
        },
      ],
    }),
  })

  if (!response.ok) {
    throw new Error(`OpenAI Vision error: ${response.statusText}`)
  }

  const data = await response.json()
  return {
    analysis: data.choices[0].message.content,
    provider: 'openai',
    model,
  }
}

async function analyzeWithGemini(
  imageUrl: string,
  prompt: string,
  options: VisionOptions
): Promise<VisionResult> {
  const model = options.model || GEMINI_MODEL

  // Fetch image and convert to base64
  const imageResponse = await fetch(imageUrl)
  const imageBuffer = await imageResponse.arrayBuffer()
  const base64Image = Buffer.from(imageBuffer).toString('base64')
  const mimeType = imageResponse.headers.get('content-type') || 'image/jpeg'

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY! },
      body: JSON.stringify({
        generationConfig: geminiConfig(model, options.maxTokens || 2048),
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: base64Image,
                },
              },
            ],
          },
        ],
      }),
    }
  )

  if (!response.ok) {
    throw new Error(`Gemini Vision error: ${response.statusText}`)
  }

  const data = await response.json()
  return {
    analysis: geminiText(data),
    provider: 'gemini',
    model,
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Helper Functions
// ═══════════════════════════════════════════════════════════════════════════

function selectChatProvider(): AIProvider {
  const order = selectChatProviderOrder()
  if (order.length === 0) throw new Error('No chat provider configured')
  return order[0]
}

function selectChatProviderOrder(): AIProvider[] {
  const candidates: AIProvider[] = []

  if (hasAnthropicAI() && !isProviderPenalized('anthropic')) candidates.push('anthropic')
  if (hasOpenAI() && !isProviderPenalized('openai')) candidates.push('openai')
  if (hasGemini() && !isProviderPenalized('gemini')) candidates.push('gemini')

  if (candidates.length === 0) {
    if (hasAnthropicAI()) candidates.push('anthropic')
    if (hasOpenAI()) candidates.push('openai')
    if (hasGemini()) candidates.push('gemini')
  }

  return candidates
}

function selectVisionProvider(): 'anthropic' | 'openai' | 'gemini' {
  const order = selectVisionProviderOrder()
  if (order.length === 0) throw new Error('No vision provider configured')
  return order[0]
}

function selectVisionProviderOrder(): Array<'anthropic' | 'openai' | 'gemini'> {
  const candidates: Array<'anthropic' | 'openai' | 'gemini'> = []

  if (hasAnthropicAI() && !isProviderPenalized('anthropic')) candidates.push('anthropic')
  if (hasOpenAI() && !isProviderPenalized('openai')) candidates.push('openai')
  if (hasGemini() && !isProviderPenalized('gemini')) candidates.push('gemini')

  if (candidates.length === 0) {
    if (hasAnthropicAI()) candidates.push('anthropic')
    if (hasOpenAI()) candidates.push('openai')
    if (hasGemini()) candidates.push('gemini')
  }

  return candidates
}

// Cost per 1M tokens
const COSTS: Record<string, Record<string, { input: number; output: number }>> = {
  anthropic: {
    ...CLAUDE_COSTS,
    'claude-haiku-4-5-20251001': { input: 1.0, output: 5.0 },
  },
  openai: {
    ...OPENAI_COSTS,
  },
  gemini: {
    ...GEMINI_COSTS,
  },
}

export function calculateCost(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const providerCosts = COSTS[provider]
  const modelCosts = providerCosts?.[model] || { input: 1.0, output: 1.0 }
  return (inputTokens / 1_000_000) * modelCosts.input + (outputTokens / 1_000_000) * modelCosts.output
}
