import 'server-only'

import type { z } from 'zod'
import { zodToOpenApiSchema } from '@/lib/openapi/zodToOpenApi'
import { callLLM } from '@/lib/llm/pool'

interface PooledRequest<T> {
  system: string
  message: string
  schema: z.ZodTypeAny
  /** Null means invalid; the same check as for the first model. */
  parse: (output: unknown) => T | null
  replyTokens: number
}

/**
 * Asks the providers of LLM_PROVIDER_ORDER for the same JSON after the first model
 * gave no valid answer. Never throws: null means that no provider answered.
 */
export async function generateStructuredFromPool<T>(request: PooledRequest<T>, budgetMs: number) {
  if (budgetMs <= 0) return null
  try {
    const result = await callLLM([{ role: 'user', content: request.message }], {
      systemPrompt: `${request.system}\n\nReply with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(zodToOpenApiSchema(request.schema))}`,
      maxTokens: request.replyTokens * 2,
      signal: AbortSignal.timeout(budgetMs),
    })
    let data: T | null = null
    try {
      const { content } = result
      data = request.parse(JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)))
    } catch {
      console.warn(`[concierge/pool] ${result.provider} returned no valid JSON`)
    }
    // The call is paid for even when its output is unusable.
    return { data, model: result.model, usage: result.usage, costUsd: result.costUsd }
  } catch (error) {
    console.warn('[concierge/pool] No answer:', error instanceof Error ? error.message : 'unknown')
    return null
  }
}
