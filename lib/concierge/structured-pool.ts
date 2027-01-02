import 'server-only'

import type { z } from 'zod'
import { zodToOpenApiSchema } from '@/lib/openapi/zodToOpenApi'
import { callLLM, type PoolProvider, type PoolSpending } from '@/lib/llm/pool'

interface PooledRequest<T> {
  system: string
  message: string
  schema: z.ZodTypeAny
  /** Null means invalid; the same check as for the first model. */
  parse: (output: unknown) => T | null
  replyTokens: number
}

interface PoolLimits {
  /** For all providers together */
  budgetMs: number
  maxCostUsd: number
  exclude?: PoolProvider[]
  last?: PoolProvider
}

function parseAnswer<T>(content: string, parse: PooledRequest<T>['parse']): T | null {
  try {
    return parse(JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)))
  } catch {
    return null
  }
}

/**
 * Asks the providers of LLM_PROVIDER_ORDER for the same JSON after the first model gave no valid
 * answer. An invalid answer sends the question to the next provider, within both limits.
 * Never throws: `data` is null when nobody answered, and `spent` then still says what it cost.
 */
export async function generateStructuredFromPool<T>(
  request: PooledRequest<T>,
  { budgetMs, maxCostUsd, exclude, last }: PoolLimits
): Promise<{ data: T | null; model: string | null; spent: PoolSpending }> {
  const spent: PoolSpending = { inputTokens: 0, outputTokens: 0, costUsd: 0 }
  if (budgetMs <= 0) return { data: null, model: null, spent }
  try {
    const { content, model } = await callLLM([{ role: 'user', content: request.message }], {
      systemPrompt: `${request.system}\n\nReply with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(zodToOpenApiSchema(request.schema))}`,
      maxTokens: request.replyTokens * 2,
      signal: AbortSignal.timeout(budgetMs),
      validate: (answer) => parseAnswer(answer, request.parse) !== null,
      maxCostUsd,
      exclude,
      last,
      spent,
    })
    return { data: parseAnswer(content, request.parse), model, spent }
  } catch (error) {
    console.warn('[concierge/pool] No answer:', error instanceof Error ? error.message : 'unknown')
    return { data: null, model: null, spent }
  }
}
