/**
 * Semantic Cache for LiftGO AI
 *
 * Vector-similarity cache: before calling LLM, embed the user message and
 * search for a cached response with similarity >= threshold. If found,
 * return instantly. Otherwise call LLM and store the result.
 *
 * Off unless AI_SEMANTIC_CACHE_ENABLED=true; then no text leaves for an embedding.
 * All lookups and stores are scoped by user_id to prevent cross-user leakage.
 *
 * Storage: Redis (Upstash) for response text + TTL, pgvector for embeddings.
 * Falls back gracefully — cache miss just calls LLM normally.
 */

import { getRedis } from '@/lib/cache/redis-client'
import { isAdvancedAIOn } from './advanced-flags'
import { generateEmbedding } from './rag'
import { createClient } from '@supabase/supabase-js'
import { env } from '@/lib/env'

const SIMILARITY_THRESHOLD = 0.95
const CACHE_TTL_SECONDS = 12 * 60 * 60 // 12 hours
const MAX_CACHED_RESPONSE_LENGTH = 10_000

const supabaseAdmin = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL || 'http://localhost:54321',
  env.SUPABASE_SERVICE_ROLE_KEY || 'development-service-role-key'
)

export interface SemanticCacheResult {
  hit: boolean
  response: string | null
  similarity?: number
  cacheId?: string
}

/**
 * Look up a semantically similar cached response scoped to the given user.
 * Returns { hit: true, response } on cache hit, { hit: false } on miss.
 */
export async function getSemanticCachedResponse(
  userMessage: string,
  agentType: string,
  userId: string,
  onSpend?: () => void
): Promise<SemanticCacheResult> {
  if (!isAdvancedAIOn('AI_SEMANTIC_CACHE_ENABLED')) return { hit: false, response: null }
  try {
    const embedding = await generateEmbedding(userMessage, onSpend)

    const { data, error } = await supabaseAdmin.rpc('match_semantic_cache', {
      query_embedding: JSON.stringify(embedding),
      agent_type_filter: agentType,
      user_id_filter: userId,
      match_threshold: SIMILARITY_THRESHOLD,
      match_count: 1,
    })

    if (error || !data || data.length === 0) {
      return { hit: false, response: null }
    }

    const match = data[0]
    const cacheKey = `sem_cache:${match.id}`

    const redis = getRedis()
    if (redis) {
      const cachedResponse = await redis.get<string>(cacheKey)
      if (cachedResponse) {
        return {
          hit: true,
          response: cachedResponse,
          similarity: match.similarity,
          cacheId: match.id,
        }
      }
    }

    if (match.response_text) {
      return {
        hit: true,
        response: match.response_text,
        similarity: match.similarity,
        cacheId: match.id,
      }
    }

    return { hit: false, response: null }
  } catch (err) {
    console.warn('[SemanticCache] Lookup failed, proceeding without cache:', err)
    return { hit: false, response: null }
  }
}

/**
 * Store a response in the semantic cache scoped to the given user.
 */
export async function setSemanticCachedResponse(
  userMessage: string,
  agentType: string,
  response: string,
  userId: string
): Promise<void> {
  if (!isAdvancedAIOn('AI_SEMANTIC_CACHE_ENABLED')) return
  if (response.length > MAX_CACHED_RESPONSE_LENGTH) return

  try {
    const embedding = await generateEmbedding(userMessage)

    const { data: inserted, error } = await supabaseAdmin
      .from('semantic_cache')
      .insert({
        user_id: userId,
        user_message: userMessage.slice(0, 500),
        agent_type: agentType,
        response_text: response,
        embedding: JSON.stringify(embedding),
      })
      .select('id')
      .single()

    if (error) {
      console.warn('[SemanticCache] Insert failed:', error.message)
      return
    }

    const redis = getRedis()
    if (redis && inserted?.id) {
      await redis.set(`sem_cache:${inserted.id}`, response, { ex: CACHE_TTL_SECONDS }).catch(() => {})
    }
  } catch (err) {
    console.warn('[SemanticCache] Store failed:', err)
  }
}
