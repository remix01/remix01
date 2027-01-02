/**
 * RAG (Retrieval-Augmented Generation) Module for LiftGO
 *
 * Provides semantic search capabilities using pgvector embeddings.
 * Supports tasks, obrtnik profiles, messages, and offers.
 *
 * Off unless AI_RAG_ENABLED=true: searches return nothing and no text leaves for an embedding.
 *
 * Embedding providers (priority order):
 * 1. OpenAI text-embedding-3-small (1536 dim)
 * 2. Gemini text-embedding-004 (768 dim, padded to 1536)
 */

import { withBudget } from '@/lib/ai/budget'
import { createClient } from '@supabase/supabase-js'
import { isAdvancedAIOn } from './advanced-flags'
import { asData } from './untrusted'
import { env, hasOpenAI, hasGemini, hasVoyageAPI } from '@/lib/env'

// Use service role for embedding operations
const supabaseAdmin = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL || 'http://localhost:54321',
  env.SUPABASE_SERVICE_ROLE_KEY || 'development-service-role-key'
)

// Embedding configuration - standardized to 1536 dimensions
const EMBEDDING_DIMENSIONS = 1536
const OPENAI_QUOTA_COOLDOWN_MS = 60 * 60 * 1000 // 1 hour
let openAIQuotaBlockedUntil = 0
let hasLoggedOpenAIQuotaCooldown = false

class EmbeddingProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EmbeddingProviderUnavailableError'
  }
}

class EmbeddingQuotaExceededError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EmbeddingQuotaExceededError'
  }
}

function normalizeEmbeddingDimensions(embedding: number[]): number[] {
  if (embedding.length === EMBEDDING_DIMENSIONS) {
    return embedding
  }

  if (embedding.length > EMBEDDING_DIMENSIONS) {
    return embedding.slice(0, EMBEDDING_DIMENSIONS)
  }

  return [...embedding, ...new Array(EMBEDDING_DIMENSIONS - embedding.length).fill(0)]
}

function isOpenAIQuotaError(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const error = (payload as { error?: { code?: string; type?: string } }).error
  if (!error) return false
  return error.code === 'insufficient_quota' || error.type === 'insufficient_quota'
}

export type EmbeddingTarget = 'tasks' | 'obrtnik_profiles' | 'sporocila' | 'ponudbe'

export interface RAGContext {
  tasks?: Array<{
    id: string
    title: string
    description: string
    similarity: number
  }>
  obrtniki?: Array<{
    id: string
    business_name: string
    description: string
    similarity: number
  }>
  messages?: Array<{
    id: string
    message: string
    created_at: string
    similarity: number
  }>
  offers?: Array<{
    id: string
    message: string
    price_estimate: number
    similarity: number
  }>
}

// ═══════════════════════════════════════════════════════════════════════════
// Embedding Generation
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Generate embedding for text using available provider
 * Priority: OpenAI > Voyage > Gemini
 * @param onSpend Called when a provider answered, or may have answered, and so charges for the text.
 */
export async function generateEmbedding(text: string, onSpend?: () => void): Promise<number[]> {
  // Clean and truncate text
  const cleanText = text.replace(/\s+/g, ' ').trim().slice(0, 8000)

  if (!cleanText) {
    throw new Error('Cannot generate embedding for empty text')
  }

  let hasConfiguredProvider = false
  let hasQuotaFailure = false
  const providerErrors: string[] = []

  // Try OpenAI embeddings (primary - best quality)
  if (hasOpenAI()) {
    hasConfiguredProvider = true
    if (Date.now() < openAIQuotaBlockedUntil) {
      hasQuotaFailure = true
      if (!hasLoggedOpenAIQuotaCooldown) {
        console.info(
          '[RAG] Skipping OpenAI embeddings during quota cooldown window; trying fallback providers.'
        )
        hasLoggedOpenAIQuotaCooldown = true
      }
    } else {
      hasLoggedOpenAIQuotaCooldown = false
      try {
        const response = await fetch('https://api.openai.com/v1/embeddings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          },
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            input: cleanText,
            dimensions: EMBEDDING_DIMENSIONS,
          }),
        })

        if (response.ok) {
          onSpend?.()
          const data = await response.json()
          return normalizeEmbeddingDimensions(data.data[0].embedding as number[])
        }
        if (response.status >= 500) onSpend?.() // proves nothing about the cost
        let errorPayload: unknown = null
        try {
          errorPayload = await response.json()
        } catch {
          errorPayload = { error: { message: 'Non-JSON error response from OpenAI embeddings API' } }
        }

        if (isOpenAIQuotaError(errorPayload)) {
          hasQuotaFailure = true
          openAIQuotaBlockedUntil = Date.now() + OPENAI_QUOTA_COOLDOWN_MS
          hasLoggedOpenAIQuotaCooldown = false
          console.warn(
            `[RAG] OpenAI embeddings quota exceeded. Cooling down for ${Math.round(OPENAI_QUOTA_COOLDOWN_MS / 60000)} minutes before retrying.`
          )
        } else {
          providerErrors.push('openai_request_failed')
          console.warn('OpenAI embedding failed:', errorPayload)
        }
      } catch (error) {
        onSpend?.()
        providerErrors.push('openai_network_error')
        console.warn('OpenAI embedding error:', error)
      }
    }
  }

  // Try Voyage embeddings (secondary)
  if (hasVoyageAPI()) {
    hasConfiguredProvider = true
    try {
      const response = await fetch('https://api.voyageai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.VOYAGE_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'voyage-3',
          input: cleanText,
        }),
      })

      if (response.ok) {
        onSpend?.()
        const data = await response.json()
        return normalizeEmbeddingDimensions(data.data[0].embedding as number[])
      }
      if (response.status >= 500) onSpend?.()
      const errorPayload = await response.text()
      providerErrors.push(`voyage_request_failed:${response.status}`)
      console.warn('Voyage embedding failed:', errorPayload)
    } catch (error) {
      onSpend?.()
      providerErrors.push('voyage_network_error')
      console.warn('Voyage embedding error:', error)
    }
  }

  // Try Gemini embeddings (fallback)
  if (hasGemini()) {
    hasConfiguredProvider = true
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key=${env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'models/text-embedding-004',
            content: { parts: [{ text: cleanText }] },
          }),
        }
      )

      if (response.ok) {
        onSpend?.()
        const data = await response.json()
        const embedding = data.embedding.values as number[]
        return normalizeEmbeddingDimensions(embedding)
      }
      if (response.status >= 500) onSpend?.()
      const errorPayload = await response.text()
      providerErrors.push(`gemini_request_failed:${response.status}`)
      console.warn('Gemini embedding failed:', errorPayload)
    } catch (error) {
      onSpend?.()
      providerErrors.push('gemini_network_error')
      console.warn('Gemini embedding error:', error)
    }
  }

  if (!hasConfiguredProvider) {
    throw new EmbeddingProviderUnavailableError(
      'No embedding API available. Configure OPENAI_API_KEY, VOYAGE_API_KEY, or GEMINI_API_KEY.'
    )
  }

  if (hasQuotaFailure && providerErrors.length === 0) {
    throw new EmbeddingQuotaExceededError(
      'All configured embedding providers are rate-limited or in cooldown.'
    )
  }

  const details = providerErrors.length > 0 ? ` (${providerErrors.join(', ')})` : ''
  throw new Error(`Embedding generation failed for all configured providers${details}.`)
}

// ═══════════════════════════════════════════════════════════════════════════
// Embedding Storage
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Store embedding for a specific record
 */
export async function storeEmbedding(
  table: EmbeddingTarget,
  recordId: string,
  text: string
): Promise<void> {
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return
  const embedding = await generateEmbedding(sanitizeForPrompt(text, 8000))

  const { error } = await supabaseAdmin
    .from(table)
    .update({
      embedding: JSON.stringify(embedding),
      embedding_updated_at: new Date().toISOString(),
    })
    .eq('id', recordId)

  if (error) {
    throw new Error(`Failed to store embedding: ${error.message}`)
  }
}

/**
 * Batch update embeddings for records missing them
 */
export async function backfillEmbeddings(
  table: EmbeddingTarget,
  textColumn: string,
  batchSize = 50
): Promise<{
  processed: number
  errors: number
  quotaErrors: number
  providerConfigErrors: number
}> {
  let processed = 0
  let errors = 0
  let quotaErrors = 0
  let providerConfigErrors = 0
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return { processed, errors, quotaErrors, providerConfigErrors }

  // Get records that need embedding backfill.
  // Primary signal: embedding_updated_at is null.
  // Compatibility: also include rows where embedding is null.
  const { data, error } = await supabaseAdmin
    .from(table)
    .select(`id, ${textColumn}`)
    .or('embedding_updated_at.is.null,embedding.is.null')
    .order('embedding_updated_at', { ascending: true, nullsFirst: true })
    .limit(batchSize)
  const records = data as Array<{ id: string } & Record<string, unknown>> | null

  if (error || !records) {
    throw new Error(`Failed to fetch records: ${error?.message}`)
  }

  for (const record of records) {
    try {
      const text = record[textColumn as keyof typeof record] as string
      if (text) {
        // Embeddings cost at most 0.06 USD per 1M tokens (voyage-3); up to three providers are asked.
        const maxCostUsd = (Buffer.byteLength(text) * 0.06 * 3) / 1_000_000
        await withBudget({ job: 'embedding-backfill' }, { model: 'embedding', maxCostUsd }, () => storeEmbedding(table, record.id, text), () => maxCostUsd)
        processed++
      }
    } catch (err) {
      console.error(`Failed to embed ${table}/${record.id}:`, err)
      errors++
      if (err instanceof EmbeddingQuotaExceededError) {
        quotaErrors++
      }
      if (err instanceof EmbeddingProviderUnavailableError) {
        providerConfigErrors++
      }
    }

    // Rate limiting - avoid hitting API limits
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  return { processed, errors, quotaErrors, providerConfigErrors }
}

// ═══════════════════════════════════════════════════════════════════════════
// Semantic Search Functions
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Semantic search for tasks
 */
export async function searchTasks(
  query: string,
  options: {
    threshold?: number
    limit?: number
    onSpend?: () => void
    categoryId?: string
  } = {}
): Promise<RAGContext['tasks']> {
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return []
  const { threshold = 0.7, limit = 10, categoryId } = options

  const embedding = await generateEmbedding(query, options.onSpend)

  const { data, error } = await supabaseAdmin.rpc('match_tasks', {
    query_embedding: JSON.stringify(embedding),
    match_threshold: threshold,
    match_count: limit,
  })

  if (error) {
    throw new Error(`Task search failed: ${error.message}`)
  }

  let results = data || []
  if (categoryId) {
    results = results.filter((t: { category_id: string }) => t.category_id === categoryId)
  }

  return results
}

/**
 * Semantic search for craftsmen profiles
 */
export async function searchObrtniki(
  query: string,
  options: {
    threshold?: number
    limit?: number
    onSpend?: () => void
    onlyAvailable?: boolean
  } = {}
): Promise<RAGContext['obrtniki']> {
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return []
  const { threshold = 0.7, limit = 10 } = options

  const embedding = await generateEmbedding(query, options.onSpend)

  const { data, error } = await supabaseAdmin.rpc('match_obrtniki', {
    query_embedding: JSON.stringify(embedding),
    match_threshold: threshold,
    match_count: limit,
  })

  if (error) {
    throw new Error(`Obrtniki search failed: ${error.message}`)
  }

  return data || []
}

/**
 * Semantic search within conversation messages
 */
export async function searchMessages(
  query: string,
  conversationId?: string,
  options: {
    threshold?: number
    limit?: number
    onSpend?: () => void
  } = {}
): Promise<RAGContext['messages']> {
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return []
  const { threshold = 0.6, limit = 20 } = options

  const embedding = await generateEmbedding(query, options.onSpend)

  const { data, error } = await supabaseAdmin.rpc('match_sporocila', {
    query_embedding: JSON.stringify(embedding),
    conversation_id: conversationId || null,
    match_threshold: threshold,
    match_count: limit,
  })

  if (error) {
    throw new Error(`Message search failed: ${error.message}`)
  }

  return data || []
}

/**
 * Semantic search for offers
 */
export async function searchOffers(
  query: string,
  taskId?: string,
  options: {
    threshold?: number
    limit?: number
    onSpend?: () => void
  } = {}
): Promise<RAGContext['offers']> {
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return []
  const { threshold = 0.6, limit = 10 } = options

  const embedding = await generateEmbedding(query, options.onSpend)

  const { data, error } = await supabaseAdmin.rpc('match_ponudbe', {
    query_embedding: JSON.stringify(embedding),
    task_id: taskId || null,
    match_threshold: threshold,
    match_count: limit,
  })

  if (error) {
    throw new Error(`Offer search failed: ${error.message}`)
  }

  return data || []
}

// ═══════════════════════════════════════════════════════════════════════════
// RAG Context Building
// ═══════════════════════════════════════════════════════════════════════════

/** Of the found requests only those of this customer: another customer's text may hold a name or an address. */
export async function onlyOwnTasks(tasks: RAGContext['tasks'], userId: string | undefined): Promise<NonNullable<RAGContext['tasks']>> {
  if (!tasks?.length || !userId) return []
  const { data } = await supabaseAdmin.from('tasks').select('id').eq('customer_id', userId).in('id', tasks.map((t) => t.id))
  const own = new Set((data ?? []).map((row) => row.id))
  return tasks.filter((task) => own.has(task.id))
}

async function onlyVerified(craftsmen: RAGContext['obrtniki']): Promise<NonNullable<RAGContext['obrtniki']>> {
  if (!craftsmen?.length) return []
  const { data } = await supabaseAdmin.from('obrtnik_profiles').select('id').eq('is_verified', true).in('id', craftsmen.map((c) => c.id))
  const verified = new Set((data ?? []).map((row) => row.id))
  return craftsmen.filter((craftsman) => verified.has(craftsman.id))
}

/**
 * Build comprehensive RAG context for an AI agent.
 * The caller must check that `userId` owns conversationId and taskId before it includes
 * messages or offers.
 */
export async function buildRAGContext(
  query: string,
  options: {
    /** The signed-in user. Without it no requests are returned. */
    userId?: string
    includeTasks?: boolean
    includeObrtniki?: boolean
    includeMessages?: boolean
    includeOffers?: boolean
    conversationId?: string
    taskId?: string
    maxPerSource?: number
    /** See generateEmbedding */
    onSpend?: () => void
  } = {}
): Promise<RAGContext> {
  if (!isAdvancedAIOn('AI_RAG_ENABLED')) return {}

  const {
    userId,
    includeTasks = true,
    includeObrtniki = true,
    includeMessages = false,
    includeOffers = false,
    conversationId,
    taskId,
    maxPerSource = 5,
    onSpend,
  } = options

  const context: RAGContext = {}
  const promises: Promise<void>[] = []

  if (includeTasks && userId) {
    promises.push(
      searchTasks(query, { limit: maxPerSource, onSpend })
        .then(async (results) => {
          context.tasks = await onlyOwnTasks(results, userId)
        })
        .catch((e) => console.warn('RAG task search failed:', e))
    )
  }

  if (includeObrtniki) {
    promises.push(
      searchObrtniki(query, { limit: maxPerSource, onSpend })
        .then(async (results) => {
          context.obrtniki = await onlyVerified(results)
        })
        .catch((e) => console.warn('RAG obrtniki search failed:', e))
    )
  }

  if (includeMessages && conversationId) {
    promises.push(
      searchMessages(query, conversationId, { limit: maxPerSource, onSpend })
        .then((results) => {
          context.messages = results
        })
        .catch((e) => console.warn('RAG message search failed:', e))
    )
  }

  if (includeOffers && taskId) {
    promises.push(
      searchOffers(query, taskId, { limit: maxPerSource, onSpend })
        .then((results) => {
          context.offers = results
        })
        .catch((e) => console.warn('RAG offers search failed:', e))
    )
  }

  await Promise.allSettled(promises)

  return context
}

const SENSITIVE_PATTERNS = [
  /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g, // IBAN
  /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g,             // credit card
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,       // email
  /(?:geslo|password|lozinka|passwort)\s*[:=]\s*\S+/gi,        // password patterns
  /(?<![\w])(?:(?:\+|00)\s?386\s?(?:\(0\)\s?)?|0)[1-9]\d?(?:[\s/.-]?\d){6,7}(?!\d)/g, // SI phone numbers
]

function sanitizeForPrompt(text: string | null | undefined, max = 200): string {
  let sanitized = text ?? ''
  for (const pattern of SENSITIVE_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[ODSTRANJENO]')
  }
  return sanitized.slice(0, max)
}

/**
 * RAG context as a data block for a *user* message (never the system prompt).
 * Contacts are masked as a second layer; the first is that buildRAGContext only returns
 * the user's own requests and conversations and public profiles of verified craftsmen.
 */
export function formatRAGContextForPrompt(context: RAGContext): string {
  const percent = (similarity: number) => `podobnost: ${(similarity * 100).toFixed(0)}%`
  const sections = [
    ['Vaša podobna povpraševanja', context.tasks?.map((t) => `${sanitizeForPrompt(t.title)} (${percent(t.similarity)}): ${sanitizeForPrompt(t.description)}`)],
    ['Relevantni mojstri', context.obrtniki?.map((o) => `${sanitizeForPrompt(o.business_name)} (${percent(o.similarity)}): ${sanitizeForPrompt(o.description)}`)],
    ['Pretekli pogovori', context.messages?.map((m) => `[${m.created_at}]: ${sanitizeForPrompt(m.message, 150)}`)],
    ['Ponudbe za to povpraševanje', context.offers?.map((o) => `€${o.price_estimate}: ${sanitizeForPrompt(o.message, 150)}`)],
  ] as const

  const text = sections
    .filter(([, lines]) => lines?.length)
    .map(([title, lines]) => `## ${title}:\n${lines!.map((line) => `- ${line}`).join('\n')}`)
    .join('\n\n')
  return asData('LiftGO', text, 3000)
}
