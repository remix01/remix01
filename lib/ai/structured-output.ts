/**
 * Structured Output Schemas for LiftGO AI Agents
 *
 * Each agent has a Zod schema defining its expected output.
 * Used with Anthropic's tool_choice to force structured JSON responses,
 * then validated server-side before storage.
 */

import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { CLAUDE_COSTS, claudeParams } from '@/lib/ai/models'
import { isProviderFault } from '@/lib/llm/router'
import { isAIQuotaGuardOn, isUnbilled } from '@/lib/rate-limit/ai-quota'
import { zodToOpenApiSchema } from '@/lib/openapi/zodToOpenApi'

// ═══════════════════════════════════════════════════════════════════════════
// Agent Output Schemas
// ═══════════════════════════════════════════════════════════════════════════

export const OfferComparisonSchema = z.object({
  summary: z.string().describe('Kratka analiza v 2-3 stavkih'),
  recommendation: z.string().describe('ID priporočene ponudbe in razlog'),
  warnings: z.array(z.string()).describe('Opozorila za stranko'),
  comparison: z.array(z.object({
    ponudbaId: z.string(),
    businessName: z.string(),
    strengths: z.array(z.string()),
    weaknesses: z.array(z.string()),
    valueScore: z.number().min(1).max(10),
    comment: z.string(),
  })),
  avgPrice: z.number().optional(),
  priceRange: z.string().optional(),
})

export const VideoDiagnosisSchema = z.object({
  problemDescription: z.string(),
  severity: z.enum(['nizka', 'srednja', 'visoka']),
  suggestedCategories: z.array(z.string()),
  recommendedExperts: z.array(z.string()),
  urgency: z.enum(['normalno', 'kmalu', 'nujno']),
  descriptionForMaster: z.string(),
  descriptionForCustomer: z.string(),
  suggestedTitle: z.string(),
  warnings: z.array(z.string()),
  additionalPhotosNeeded: z.array(z.string()),
  canDiagnose: z.boolean(),
})

export const QuoteGeneratorSchema = z.object({
  greeting: z.string().describe('Uvodni pozdrav za stranko'),
  scopeOfWork: z.string().describe('Opis obsega dela'),
  priceEstimate: z.object({
    min: z.number(),
    max: z.number(),
    currency: z.literal('EUR'),
    includesVAT: z.boolean(),
  }),
  timeline: z.string().describe('Ocena trajanja del'),
  materialsIncluded: z.boolean(),
  warranty: z.string().optional(),
  draftText: z.string().describe('Celotno besedilo ponudbe'),
})

export const MaterialsListSchema = z.object({
  material_list: z.array(z.object({
    name: z.string(),
    quantity: z.string(),
    unit: z.string(),
    price_min_eur: z.number().optional(),
    price_max_eur: z.number().optional(),
  })),
  skupaj_ocena_eur: z.object({
    min: z.number(),
    max: z.number(),
  }).optional(),
  dobavitelji: z.array(z.string()).optional(),
  predracun_tekst: z.string().optional(),
})

export const JobSummarySchema = z.object({
  title: z.string(),
  summary: z.string(),
  workPerformed: z.array(z.string()),
  materialsUsed: z.array(z.string()),
  totalHours: z.number().optional(),
  recommendations: z.array(z.string()),
  warrantyNote: z.string().optional(),
})

export const ParseInquirySchema = z.object({
  title: z.string(),
  description: z.string(),
  suggestedCategory: z.string(),
  urgency: z.enum(['normalno', 'kmalu', 'nujno']),
  followUpQuestions: z.array(z.string()).max(3),
})

/** What a concierge button does. The server and the widget know no other action. */
export const CONCIERGE_ACTION_TYPES = ['submit_inquiry', 'browse_providers', 'open_form', 'ask_more', 'contact_human'] as const
export type ConciergeActionType = (typeof CONCIERGE_ACTION_TYPES)[number]

const actionLabel = z.string().min(1).max(80)

/** Details the concierge collects about a job (state.slots of a session). */
export const CONCIERGE_SLOTS = ['category', 'description', 'location', 'urgency', 'budget'] as const
export type ConciergeSlot = (typeof CONCIERGE_SLOTS)[number]

export const ConciergeSlotsSchema = z.object({
  /** Slug from the `categories` table */
  category: z.string().min(1).max(120).optional(),
  description: z.string().min(1).max(400).optional(),
  location: z.string().min(2).max(100).optional(),
  urgency: z.enum(['today', 'this_week', 'not_urgent']).optional(),
  budget: z.enum(['under_100', '100_300', 'over_300', 'no_limit']).optional(),
})
export type ConciergeSlots = z.infer<typeof ConciergeSlotsSchema>

export const ConciergeActionSchema = z.object({
  type: z.enum(CONCIERGE_ACTION_TYPES),
  label: actionLabel,
  payload: z.record(z.unknown()).optional(),
})

/** A chip: one tap saves the value, without a call of the model. */
export const FillSlotActionSchema = z.object({
  type: z.literal('fill_slot'),
  slot: z.enum(CONCIERGE_SLOTS),
  label: actionLabel,
  value: z.string().min(1).max(400),
})
export type ConciergeAction = z.infer<typeof ConciergeActionSchema> | z.infer<typeof FillSlotActionSchema>

export const ConciergeCardSchema = z.discriminatedUnion('type', [
  // Values are texts to show, not codes.
  z.object({ type: z.literal('summary'), title: z.string(), slots: z.record(z.enum(CONCIERGE_SLOTS), z.string()) }),
  // Never a price: an indicative rate per hour.
  z.object({
    type: z.literal('price'),
    label: z.string(),
    range_min: z.number(),
    range_max: z.number(),
    currency: z.literal('EUR'),
    unit: z.literal('hour'),
    note: z.string(),
  }),
  z.object({
    type: z.literal('providers'),
    title: z.string(),
    providers: z.array(z.object({
      id: z.string(),
      name: z.string(),
      category: z.string(),
      city: z.string().nullable(),
      /** Null until the first review */
      rating: z.number().nullable(),
    })).min(1).max(3),
  }),
])
export type ConciergeCard = z.infer<typeof ConciergeCardSchema>

/** `data` of /api/v1/concierge. Model, cost and intent are only logged. */
export const ConciergeReplySchema = z.object({
  reply: z.string().min(1).max(2500),
  actions: z.array(z.union([ConciergeActionSchema, FillSlotActionSchema])),
  cards: z.array(ConciergeCardSchema),
  canSubmitInquiry: z.boolean(),
  meta: z.object({ cached: z.boolean(), request_id: z.string() }),
})
export type ConciergeReply = z.infer<typeof ConciergeReplySchema>

// ═══════════════════════════════════════════════════════════════════════════
// Schema Registry
// ═══════════════════════════════════════════════════════════════════════════

export const AGENT_OUTPUT_SCHEMAS: Record<string, z.ZodType> = {
  offer_comparison: OfferComparisonSchema,
  video_diagnosis: VideoDiagnosisSchema,
  quote_generator: QuoteGeneratorSchema,
  materials_agent: MaterialsListSchema,
  job_summary: JobSummarySchema,
  parse_inquiry: ParseInquirySchema,
}

// ═══════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Validate and parse an AI response against the agent's schema.
 * Returns { success: true, data } or { success: false, raw, error }.
 */
export function validateAgentOutput<T extends z.ZodType>(
  schema: T,
  rawText: string
): { success: true; data: z.infer<T> } | { success: false; raw: string; error: string } {
  const jsonMatch = rawText.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    return { success: false, raw: rawText, error: 'No JSON object found in response' }
  }

  try {
    const parsed = JSON.parse(jsonMatch[0])
    const result = schema.safeParse(parsed)
    if (result.success) {
      return { success: true, data: result.data }
    }
    return {
      success: false,
      raw: rawText,
      error: result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '),
    }
  } catch (err) {
    return { success: false, raw: rawText, error: 'Invalid JSON' }
  }
}

/**
 * Build a JSON output instruction suffix for system prompts.
 * Includes the schema description so the LLM knows the expected shape.
 */
export function buildStructuredOutputInstruction(agentType: string): string {
  const schema = AGENT_OUTPUT_SCHEMAS[agentType]
  if (!schema) return ''

  return '\n\nOdgovori SAMO v veljavnem JSON formatu brez markdown blokov. Struktura mora vsebovati vsa zahtevana polja.'
}

/** JSON Schema for output_config.format, which requires closed objects. */
function toOutputSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const close = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(close)
    if (!node || typeof node !== 'object') return node
    const copy = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, close(value)]))
    return copy.type === 'object' ? { ...copy, additionalProperties: false } : copy
  }
  return close(zodToOpenApiSchema(schema)) as Record<string, unknown>
}

interface StructuredRequest<T> {
  model: keyof typeof CLAUDE_COSTS
  system: string
  message: string
  /** Shape the model is asked for */
  schema: z.ZodTypeAny
  /** Own check of the output: the API does not guarantee the schema. Null means invalid. */
  parse: (output: unknown) => T | null
  /** Room for the visible reply, in tokens */
  replyTokens: number
}

const STRUCTURED_ATTEMPTS = 2 // one retry after invalid output
const STRUCTURED_TIMEOUT_MS = 20_000

function structuredParams(request: StructuredRequest<unknown>) {
  const params = claudeParams(request.model, request.replyTokens)
  return {
    ...params,
    system: request.system,
    messages: [{ role: 'user' as const, content: request.message }],
    output_config: {
      ...('output_config' in params ? params.output_config : {}),
      format: { type: 'json_schema' as const, schema: toOutputSchema(request.schema) },
    },
  }
}

const costOf = (model: keyof typeof CLAUDE_COSTS, input: number, output: number) =>
  (input * CLAUDE_COSTS[model].input + output * CLAUDE_COSTS[model].output) / 1_000_000

/** Cost of one attempt that uses everything it may. A token is at least one byte. */
function maxAttemptCost(request: StructuredRequest<unknown>): number {
  const params = structuredParams(request)
  const FORMAT_OVERHEAD_TOKENS = 1000
  return costOf(request.model, Buffer.byteLength(JSON.stringify(params)) + FORMAT_OVERHEAD_TOKENS, params.max_tokens)
}

/** The most that generateStructured can cost for this request, in USD. */
export const maxStructuredCost = <T>(request: StructuredRequest<T>) => maxAttemptCost(request) * STRUCTURED_ATTEMPTS

/**
 * Asks the model for output in a schema (output_config.format, which Haiku and
 * Sonnet both support; Sonnet rejects a forced tool_choice). Never throws, so
 * the caller always learns the cost. `data` is null when there is no valid output.
 */
export async function generateStructured<T>(client: Anthropic, request: StructuredRequest<T>) {
  // unclearUsd: what a failed call may have cost although costUsd does not count it
  // refused: the model declined the question, or the request itself is wrong. Not for another provider.
  const result = { data: null as T | null, tokensIn: 0, tokensOut: 0, costUsd: 0, unclearUsd: 0, refused: false }

  for (let attempt = 1; attempt <= STRUCTURED_ATTEMPTS && result.data === null; attempt++) {
    try {
      // The SDK's own retries would add calls that nobody counts.
      const response = await client.messages.create(structuredParams(request), {
        maxRetries: 0,
        timeout: STRUCTURED_TIMEOUT_MS,
      })
      result.tokensIn += response.usage.input_tokens
      result.tokensOut += response.usage.output_tokens
      result.costUsd += costOf(request.model, response.usage.input_tokens, response.usage.output_tokens)

      const text = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
      // With any other stop reason (max_tokens, refusal) the output may not match the schema.
      if (response.stop_reason === 'refusal') result.refused = true
      if (response.stop_reason === 'end_turn') result.data = request.parse(parseJson(text))
      if (result.data === null) console.warn(`[structured-output] Invalid output, attempt ${attempt}, stop: ${response.stop_reason}`)
    } catch (error) {
      if (!isProviderFault(error)) result.refused = true
      // An error response is not billed. After a timeout or a dropped connection
      // the call may still have run, so its full cost is counted.
      // A server error proves nothing either, so the guard counts it as well.
      const answered = isAIQuotaGuardOn()
        ? isUnbilled(error)
        : error instanceof Anthropic.APIError && error.status !== undefined
      if (!answered) result.costUsd += maxAttemptCost(request)
      else if (!isUnbilled(error)) result.unclearUsd += maxAttemptCost(request)
      console.error('[structured-output] Model call failed:', error instanceof Error ? error.message : error)
      break
    }
  }
  return result
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
