# 07 · LLM Router Architecture

Status: proposal.

## 1. Decision

Introduce a small, stable interface in Phase 1 with **one provider, Anthropic**, which already runs in production. Add another provider only in Phase 7, and only with measured need. Existing AI routes are not moved in the first phase.

## 2. Current state

| Component | Assessment |
|---|---|
| `lib/ai/provider-pool.ts` `getAnthropicClient()` | Good. Reuse as the only client |
| `lib/model-router.ts` | Chooses a model from message length and keywords. Suitable for chat, not for fixed engine tasks. The cost table is reusable, but prices must be checked against the provider's current list |
| `lib/ai/providers.ts` | Multi-provider fallback for admin routes. Has no budget, structured output or run ID. Leave as is |
| `lib/ai/langgraph.ts` | One OpenAI call, logged with zero cost. Candidate for later removal |
| `lib/ai/ai-guard.ts` | Circuit breaker per server instance. Reuse |
| Vercel AI SDK packages | Installed. Already offer provider adapters and structured output; evaluate in Phase 7 before writing own adapters |
| Ollama | Not present in the code |

Model names are written directly in several files, for example in `lib/agent/liftgo-agent.ts` and `analyzeImage()`. Engine code must not repeat this.

## 3. Interface

```ts
export type LlmTask = 'extract_intent' | 'propose_decomposition' | 'rephrase_explanation'

export interface LlmRequest<T> {
  task: LlmTask                    // callers name the task, never the model
  system: string
  untrustedInput: string
  schema: z.ZodType<T>
  promptVersion: string
  context: { intentId: string; jobId: string; correlationId: string }
  signal: AbortSignal
}

export type LlmResult<T> =
  | { ok: true; data: T; usage: LlmUsage }
  | { ok: false; code: 'BUDGET_EXCEEDED' | 'TIMEOUT' | 'INVALID_OUTPUT'
        | 'REFUSED' | 'UNAVAILABLE'; usage?: LlmUsage }

export interface LlmUsage {
  provider: string; model: string
  tokensIn: number; tokensOut: number
  costUsd: number; latencyMs: number
}

export interface LlmClient { generate<T>(request: LlmRequest<T>): Promise<LlmResult<T>> }
```

Provider adapters implement a second, internal interface. Workers and planner see only `LlmClient`.

## 4. Order of steps in `generate()`

1. Kill switch and circuit breaker.
2. Look up the task in the route table.
3. Reserve the maximum cost with `reserve_intent_budget()`.
4. Call the provider with structured output through a forced tool choice and with a timeout.
5. Validate with zod. On failure, one repair attempt, which needs its own reservation.
6. Record tokens, cost and result, **including failures**.

The current `structured-output.ts` finds JSON in text with a regular expression. Forced structured output replaces this for engine tasks.

## 5. Model per task

| Task | Model class | Timeout | Output limit |
|---|---|---|---|
| Extract intent | Small, fast | 12 s | 1,500 tokens |
| Propose decomposition (only when more than one trade is likely) | Medium | 15 s | 1,500 tokens |
| Rephrase explanation | Small | 8 s | 400 tokens |
| Matching, scoring, price, availability, verification | **None, code only** | | |

Concrete model names live in one configuration file with version and price. A change is a pull request with an evaluation result, and it changes `prompt_version` or the model stored in the evidence.

## 6. Fallback

| Situation | Behaviour |
|---|---|
| Temporary provider error | One retry, then the rule-based fallback |
| Invalid output | One repair attempt, then the fallback |
| Refusal | No retry; `needs_info` for manual handling |
| Budget used up | Fallback without LLM |

The fallback already exists as `buildFallback()` in `/api/ai/parse-inquiry`: it derives title and urgency with rules. It should move to a shared module without changing the route's behaviour.

A **second provider as fallback is not justified now**. AI is an enrichment, the request works without it, and every additional provider needs its own evaluation, data processing agreement and key.

## 7. When to add a provider

| Provider | Useful when | Condition |
|---|---|---|
| OpenAI | The main provider's outages measurably reduce the share of requests with an intent | Same evaluation set reaches the same quality |
| Ollama (local) | Data must not leave own infrastructure, or volume makes API costs significant | Needs a permanently running server. Vercel Functions cannot host it, and at about 0.003 USD per call it would cost far more than it saves |

## 8. Evaluation before every change

- At least 60 Slovenian requests with expected category, urgency, task count and missing fields. Use invented or fully anonymised texts.
- Target: category correct in at least 90 %, valid schema in at least 99 %, no invented scope item after the quote check.
- Include injection attempts, very short texts and mixed languages.
- Store the result in the pull request.

Only 21 real requests exist, so the first set must be written by hand together with someone who knows the trades.
