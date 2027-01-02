/**
 * AI Tools Module for LiftGO
 *
 * Defines tools that AI agents can use via function calling.
 *
 * Every tool here is read-only. The handlers use the service role and their
 * input is chosen by the model from user text, so each handler that takes an id
 * must check the signed-in user's access to it (see request-access.ts). Do not
 * add tools that run code, edit files or change payment and offer state.
 */

import type { Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isAdvancedAIOn } from './advanced-flags'
import { getRequestAccess } from './request-access'

export const AI_TOOLS: Tool[] = [
  {
    name: 'search_similar_tasks',
    description: 'Poišče podobna povpraševanja istega uporabnika z uporabo semantičnega iskanja',
    input_schema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'Iskalni niz (opis dela)' },
        limit: { type: 'number', description: 'Maksimalno število rezultatov' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_task_details',
    description: 'Pridobi podrobnosti o povpraševanju',
    input_schema: {
      type: 'object' as const,
      properties: {
        task_id: { type: 'string', description: 'UUID povpraševanja' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'get_market_price_range',
    description: 'Pridobi tržni razpon cen za podobna dela',
    input_schema: {
      type: 'object' as const,
      properties: {
        work_description: { type: 'string', description: 'Opis dela' },
      },
      required: ['work_description'],
    },
  },
  {
    name: 'find_matching_obrtniki',
    description: 'Najde mojstre, ki ustrezajo povpraševanju',
    input_schema: {
      type: 'object' as const,
      properties: {
        category_id: { type: 'string', description: 'UUID kategorije' },
        location: { type: 'string', description: 'Lokacija' },
      },
      required: ['category_id'],
    },
  },
]

export interface ToolContext {
  /** The signed-in user on whose behalf the agent runs */
  userId: string
  agentType: string
}

export type ToolHandler = (input: Record<string, unknown>, context: ToolContext) => Promise<unknown>

const MAX_RESULTS = 10

function clampLimit(limit: unknown, fallback: number): number {
  const value = Math.trunc(Number(limit))
  if (!Number.isFinite(value) || value < 1) return fallback
  return Math.min(value, MAX_RESULTS)
}

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  async search_similar_tasks(input, { userId }) {
    const query = String(input.query ?? '').slice(0, 1000)
    const { onlyOwnTasks, searchTasks } = await import('./rag')
    // Only the user's own requests: even the title of another customer's may hold a name or an address
    const tasks = await onlyOwnTasks(await searchTasks(query, { limit: clampLimit(input.limit, 5) }), userId)
    return tasks.map((task) => ({ title: task.title, similarity: task.similarity }))
  },

  async get_task_details(input, { userId }) {
    const requestId = String(input.task_id ?? '')
    // The same answer for "missing" and "not yours", so ids cannot be probed
    if (!(await getRequestAccess(userId, requestId))) {
      throw new Error('Povpraševanje ni najdeno ali nimate dostopa.')
    }

    const { data, error } = await supabaseAdmin
      .from('povprasevanja')
      .select('id, title, description, status, category_id, location_city, urgency, created_at')
      .eq('id', requestId)
      .maybeSingle()

    if (error || !data) throw new Error('Povpraševanje ni najdeno ali nimate dostopa.')
    return data
  },

  async get_market_price_range() {
    const { data, error } = await supabaseAdmin
      .from('ponudbe')
      .select('price_estimate')
      .eq('status', 'sprejeta')
      .not('price_estimate', 'is', null)
      .order('created_at', { ascending: false })
      .limit(50)

    const prices = (data ?? []).map((d) => Number(d.price_estimate)).sort((a, b) => a - b)

    // With only a few accepted offers the range would reveal individual prices
    if (error || prices.length < 5) {
      return { min: null, max: null, median: null, sample_size: 0 }
    }

    return {
      min: prices[0],
      max: prices[prices.length - 1],
      median: prices[Math.floor(prices.length / 2)],
      sample_size: prices.length,
    }
  },

  async find_matching_obrtniki(input) {
    const { findCraftsmen } = await import('@/lib/agents/matching/smartMatchingAgent')
    const matches = await findCraftsmen({
      categoryId: String(input.category_id ?? ''),
      city: input.location ? String(input.location) : null,
      limit: clampLimit(input.limit, 10),
    })
    return matches.map((match) => ({
      id: match.partnerId,
      business_name: match.businessName,
      avg_rating: match.rating,
      distance_km: match.distanceKm,
    }))
  },
}

const AGENT_TOOLS: Record<string, string[]> = {
  onboarding_assistant: ['search_similar_tasks', 'get_market_price_range'],
  provider_coach: ['search_similar_tasks', 'get_market_price_range', 'find_matching_obrtniki'],
  payment_helper: ['get_task_details'],
  support_agent: ['search_similar_tasks', 'get_task_details'],

  // Legacy aliases during migration
  work_description: ['search_similar_tasks', 'get_market_price_range'],
  offer_comparison: ['get_market_price_range'],
  scheduling_assistant: ['find_matching_obrtniki'],
  general_chat: ['search_similar_tasks'],
}

function toolNamesForAgent(agentType: string): string[] {
  // An agent without an entry gets no tools
  const names = Object.hasOwn(AGENT_TOOLS, agentType) ? AGENT_TOOLS[agentType] : []
  return isAdvancedAIOn('AI_RAG_ENABLED') ? names : names.filter((name) => name !== 'search_similar_tasks')
}

function errorResult(message: string): ToolResultBlockParam {
  return { type: 'tool_result', tool_use_id: '', content: JSON.stringify({ error: message }), is_error: true }
}

export async function executeTool(
  toolName: string,
  toolInput: Record<string, unknown>,
  context: ToolContext
): Promise<ToolResultBlockParam> {
  // The model may name any tool; only the agent's own list counts
  if (!toolNamesForAgent(context.agentType).includes(toolName) || !Object.hasOwn(TOOL_HANDLERS, toolName)) {
    return errorResult(`Orodje ni na voljo: ${toolName}`)
  }

  try {
    const result = await TOOL_HANDLERS[toolName](toolInput ?? {}, context)
    return { type: 'tool_result', tool_use_id: '', content: JSON.stringify(result), is_error: false }
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : 'Neznana napaka')
  }
}

export function getToolsForAgent(agentType: string): Tool[] {
  const toolNames = toolNamesForAgent(agentType)
  return AI_TOOLS.filter((t) => toolNames.includes(t.name))
}
