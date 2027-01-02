import { OPENAI_MODEL } from '@/lib/ai/models'
import Anthropic from '@anthropic-ai/sdk'
import { env } from '@/lib/env'
import { UnbilledError, isUnbilled, markBilling } from '@/lib/rate-limit/ai-quota'

/**
 * One way to the language models for all agents (docs/LLM_ROUTER.md, LLM_ROUTER_ENABLED).
 *
 * Claude answers. When it fails, takes too long or sends nothing, the same request goes to OpenAI,
 * once. The answer always has the form of a Claude message, so the callers do not have to know.
 * They reach the router through paidBy in lib/ai/budget.ts, which reserves every attempt from
 * the budget of the same payer. The daily quota is taken before that, once per question.
 */
export const isRouterOn = () => process.env.LLM_ROUTER_ENABLED === 'true'
export const fallbackModel = () => process.env.LLM_ROUTER_OPENAI_MODEL || OPENAI_MODEL

type Params = Anthropic.MessageCreateParamsNonStreaming
type Provider = 'anthropic' | 'openai'

/** For one attempt. Without it a call to Claude may take ten minutes. */
const ATTEMPT_TIMEOUT_MS = 30_000

// ─── Pause ───────────────────────────────────────────────────────────────────
// Kept per server instance: a wrong guess costs one failed attempt.

const FAILURES_BEFORE_PAUSE = 3
const PAUSE_MS = 60_000
const health: Record<Provider, { failures: number; pausedUntil: number }> = {
  anthropic: { failures: 0, pausedUntil: 0 },
  openai: { failures: 0, pausedUntil: 0 },
}

/** After a pause one failure is enough for the next one. An answer clears everything. */
export function reportOutcome(provider: Provider, ok: boolean, sure = false): void {
  const state = health[provider]
  if (ok) {
    state.failures = 0
    state.pausedUntil = 0
    return
  }
  state.failures = sure ? FAILURES_BEFORE_PAUSE : state.failures + 1
  if (state.failures >= FAILURES_BEFORE_PAUSE) {
    state.pausedUntil = Date.now() + PAUSE_MS
    console.warn(`[llm/router] ${provider} is paused for ${PAUSE_MS / 1000}s`)
  }
}
export const isPaused = (provider: Provider) => Date.now() < health[provider].pausedUntil

// ─── OpenAI ──────────────────────────────────────────────────────────────────

const textOf = (content: string | Array<{ type: string }>): string | null => {
  if (typeof content === 'string') return content
  return content.every((block) => block.type === 'text') ? content.map((block) => (block as Anthropic.TextBlockParam).text).join('\n') : null
}

function toOpenAIMessages(message: Anthropic.MessageParam): object[] | null {
  if (typeof message.content === 'string') return [{ role: message.role, content: message.content }]
  const parts: object[] = []
  const calls: object[] = []
  const results: object[] = []
  for (const block of message.content) {
    switch (block.type) {
      case 'text':
        parts.push({ type: 'text', text: block.text })
        break
      case 'image':
        if (block.source.type === 'url') parts.push({ type: 'image_url', image_url: { url: block.source.url } })
        else if (block.source.type === 'base64') parts.push({ type: 'image_url', image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` } })
        else return null
        break
      case 'tool_use':
        calls.push({ id: block.id, type: 'function', function: { name: block.name, arguments: JSON.stringify(block.input) } })
        break
      case 'tool_result': {
        const content = textOf(block.content ?? '')
        if (content === null) return null
        results.push({ role: 'tool', tool_call_id: block.tool_use_id, content })
        break
      }
      case 'thinking':
      case 'redacted_thinking':
        break // only Claude can read its own
      default:
        return null
    }
  }
  if (message.role === 'assistant') {
    return [{ role: 'assistant', content: parts.length ? parts : null, ...(calls.length ? { tool_calls: calls } : {}) }]
  }
  // The results must follow the calls directly
  return [...results, ...(parts.length ? [{ role: 'user', content: parts }] : [])]
}

function toOpenAIToolChoice(choice: Anthropic.ToolChoice) {
  if (choice.type === 'tool') return { type: 'function', function: { name: choice.name } }
  return choice.type === 'any' ? 'required' : choice.type
}

/** Null when the request has something that OpenAI would not get in the same way. Such a request stays with Claude. */
export function toOpenAIRequest(params: Params): Record<string, unknown> | null {
  if (params.output_config?.format || params.stop_sequences?.length) return null
  const system = textOf(params.system ?? '')
  const messages = params.messages.map(toOpenAIMessages)
  const tools = params.tools?.map((tool) =>
    'input_schema' in tool ? { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.input_schema } } : null
  )
  if (system === null || messages.includes(null) || tools?.includes(null)) return null
  return {
    model: fallbackModel(),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages.flat()],
    max_completion_tokens: params.max_tokens,
    // Chat Completions takes tools only without reasoning. `temperature` is left out: not every setting accepts it.
    reasoning_effort: 'none',
    ...(tools?.length ? { tools, ...(params.tool_choice ? { tool_choice: toOpenAIToolChoice(params.tool_choice) } : {}) } : {}),
  }
}

const STOP_REASONS: Record<string, Anthropic.StopReason> = { tool_calls: 'tool_use', length: 'max_tokens', content_filter: 'refusal' }

/** One call to OpenAI, without repeats. The answer has the form of a Claude message. */
export async function askOpenAI(request: Record<string, unknown>, signal?: AbortSignal | null, timeoutMs = ATTEMPT_TIMEOUT_MS): Promise<Anthropic.Message> {
  const timeout = AbortSignal.timeout(timeoutMs)
  const response = await fetch(`${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify(request),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  })
  if (!response.ok) {
    // The body can repeat the question, so only the status goes on.
    const message = `OpenAI answered ${response.status}`
    throw response.status < 500 && response.status !== 408 ? new UnbilledError(message, response.status) : new Error(message)
  }
  const data = await response.json()
  const { message, finish_reason } = data.choices[0]
  const text: string = message.content || message.refusal || ''
  return {
    id: data.id,
    type: 'message',
    role: 'assistant',
    model: fallbackModel(),
    content: [
      ...(text ? [{ type: 'text', text, citations: null }] : []),
      ...(message.tool_calls ?? []).map((call: { id: string; function: { name: string; arguments: string } }) => ({
        type: 'tool_use',
        id: call.id,
        name: call.function.name,
        input: JSON.parse(call.function.arguments || '{}'),
      })),
    ],
    stop_reason: message.refusal ? 'refusal' : STOP_REASONS[finish_reason] ?? 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: data.usage.prompt_tokens, output_tokens: data.usage.completion_tokens },
  } as unknown as Anthropic.Message
}

// ─── Routing ─────────────────────────────────────────────────────────────────

/** The account does not work at all: no reason to try it again soon. */
export const isAccountProblem = (error: unknown) =>
  (error instanceof Anthropic.APIError && error.status === 400 && /credit balance|usage limit/i.test(error.message)) ||
  ((error instanceof Anthropic.APIError || error instanceof UnbilledError) && (error.status === 401 || error.status === 403))

/** False when the request itself is at fault: the next provider would refuse it too. */
export function isProviderFault(error: unknown): boolean {
  if (!(error instanceof Anthropic.APIError) && !(error instanceof UnbilledError)) return true
  return isAccountProblem(error) || ![400, 413, 422].includes(error.status ?? 0)
}

/** A refusal is an answer. It is not taken to somebody else. */
const isEmpty = ({ content, stop_reason }: Anthropic.Message) =>
  stop_reason !== 'refusal' && !content?.some((block) => block.type === 'tool_use' || (block.type === 'text' && block.text.trim()))

export interface Attempts {
  /** Reserves the cost and asks Claude. */
  claude: (options: Anthropic.RequestOptions | undefined) => Promise<Anthropic.Message>
  /** Reserves the cost of a call to this model and runs it. */
  paid: (model: string, call: () => Promise<Anthropic.Message>) => Promise<Anthropic.Message>
  /** Refused by the budget: nobody else may be asked. */
  isRefused: (error: unknown) => boolean
}

export async function routeMessage(params: Params, options: Anthropic.RequestOptions | undefined, attempts: Attempts): Promise<Anthropic.Message> {
  const request = env.OPENAI_API_KEY ? toOpenAIRequest(params) : null
  if (!request) return attempts.claude(options)

  const ask: Record<Provider, () => Promise<Anthropic.Message>> = {
    anthropic: () => attempts.claude({ ...options, maxRetries: 0, timeout: options?.timeout ?? ATTEMPT_TIMEOUT_MS }),
    openai: () => attempts.paid(fallbackModel(), () => askOpenAI(request, options?.signal, options?.timeout)),
  }
  // A paused provider is the last resort, not out of the question.
  const order: Provider[] = isPaused('anthropic') && !isPaused('openai') ? ['openai', 'anthropic'] : ['anthropic', 'openai']
  const errors: Partial<Record<Provider, unknown>> = {}
  let empty: Anthropic.Message | undefined
  // The caller gives the place in the quota back after an unbilled error, so none may hide a paid attempt.
  let paid = false
  const failed = (error: unknown) => markBilling(error, paid ? 'paid' : 'unbilled')

  for (const provider of order) {
    try {
      const answer = await ask[provider]()
      const usable = !isEmpty(answer)
      reportOutcome(provider, usable)
      if (usable) {
        if (provider === 'openai') console.info('[llm/router] Answered by openai')
        return answer
      }
      empty ??= answer
      paid = true
      console.warn(`[llm/router] ${provider} sent an empty answer`)
    } catch (error) {
      if (!isUnbilled(error)) paid = true
      if (attempts.isRefused(error)) throw failed(error)
      if (options?.signal?.aborted) throw failed(error)
      errors[provider] = error
      if (!isProviderFault(error)) {
        // The routes know the errors of Claude. What OpenAI does not accept says nothing about Claude.
        if (provider === 'anthropic') throw failed(error)
        console.warn('[llm/router] openai did not accept the request')
        continue
      }
      reportOutcome(provider, false, isAccountProblem(error))
      const status = (error as { status?: number }).status
      console.warn(`[llm/router] ${provider} failed: ${status ?? (error instanceof Error ? error.name : 'unknown')}`)
    }
  }
  if (empty) return empty
  throw failed(errors.anthropic)
}

/** The model that a call is recorded and priced under. */
export const servedModel = (answer: Pick<Anthropic.Message, 'model'>, requested: string): string =>
  isRouterOn() && answer.model === fallbackModel() ? answer.model : requested
