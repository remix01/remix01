# 03 · Planner and Worker Architecture

Status: proposal.

## 1. Principles

1. **The LLM reads text and writes explanations. Code decides.** An LLM extracts the intent and may propose a decomposition. Deterministic code performs matching, distance, price ranges, scoring and every state change.
2. **A worker is a function with a contract, not an autonomous agent.** It takes validated input and returns validated output.
3. **Workers propose and existing services act.** No worker has write access to marketplace tables.
4. **The existing flow never waits for the engine.** If the engine fails, the request is submitted and distributed exactly as today.

## 2. Why existing components are extended, not replaced

| Existing option | Decision |
|---|---|
| QStash queue (`lib/jobs`) | **Use.** Add job types and a deduplication ID |
| `agent_jobs` | **Use** as the run record, with extra columns |
| `matchPartnersForRequest()` | **Use** inside the Matching Worker |
| `lead_assignments` and its SLA cron | **Use** for dispatch after approval |
| SQL task engine (`tasks`) | Do not use. Empty, not connected to requests, and claiming is defective (audit, section E) |
| `taskOrchestrator` (`service_requests`) | Do not use. Does not match the live schema and can queue an escrow release |
| Message-bus agents (`lib/agents/*-agent`) | Do not use. Never initialised; in-memory registry does not carry across serverless instances |
| `lib/ai/patterns/dynamic-spawn.ts` | Do not use. Starts chat agents from unvalidated JSON; keep only the idea of complexity analysis |
| LangGraph | Do not use. A single-node OpenAI call today; adds nothing the queue lacks |

This adds no second orchestration system. The planner is a new job type in the current queue.

## 3. Module layout

Adapted from the proposed `lib/intelligence/` structure. Only create a folder when its phase starts.

```
lib/intelligence/
  contracts/        intent.ts, workers.ts, evidence.ts        zod schemas and types
  planner/          extract-intent.ts, decompose.ts, plan.ts
  workers/          registry.ts, matching.ts, location.ts, ...
  evidence/         collect.ts, record.ts
  governance/       policy.ts, budget.ts, approvals.ts
  graphs/           resource-graph.ts, exploration-graph.ts   queries only
  llm/              client.ts                                 see document 07
  orchestration/    run-intent.ts, run-worker.ts
```

All files import `server-only`. Existing code stays where it is and is imported. For example, `workers/matching.ts` calls `lib/agents/matching/smartMatchingAgent.ts` and does not copy it.

## 4. Flow

```mermaid
sequenceDiagram
  participant API as Request route (existing)
  participant Q as QStash
  participant P as Planner
  participant W as Workers
  participant DB as Postgres
  participant H as Customer or admin
  API->>DB: insert povprasevanja (unchanged)
  API->>Q: enqueue intel_plan (failure is logged, never blocks)
  Q->>P: signed call to /api/jobs/process
  P->>DB: reserve budget, start run
  P->>P: LLM extracts intent, zod validates
  P->>DB: save service_intents, intent_tasks
  alt information missing
    P->>DB: status needs_info, end
  else ready
    P->>W: Location, then Verification, Availability, Matching, Pricing
    W->>DB: scores and evidence
    P->>DB: recommendation_created, approval request
    H->>DB: decide_approval
    DB-->>API: approved action runs in the existing service
  end
```

**Execution mode.** The first five workers are short database operations. In Phase 3 the planner runs them **in order inside one job**, within the existing 60-second limit. Separate jobs per worker are added in Phase 6, when tasks need to wait for each other. This avoids distributed coordination until it is needed.

## 5. Planner

### Responsibilities
| Step | Method |
|---|---|
| Understand the text, extract the intent | LLM, structured output |
| Match to a category | Code: compare the proposed slug with `categories`. No match gives `needs_category`; never create a category |
| Identify missing information | Code: required fields per category |
| Split into tasks | One task by default. The LLM may propose up to 6; code validates category and count |
| Determine dependencies | Code: rule table such as *plumbing before tiling*. LLM suggestions are marked as interpretation |
| Assign workers | Code: fixed sequence per task |

### Intent contract

```ts
export const ServiceIntentSchema = z.object({
  schemaVersion: z.literal('1.0'),
  title: z.string().min(3).max(200),
  summary: z.string().max(1000),
  tasks: z.array(z.object({
    title: z.string().min(3).max(200),
    categorySlug: z.string().max(100).nullable(),
    scope: z.array(z.object({
      key: z.string().max(60),
      value: z.string().max(200),
      quote: z.string().max(200),        // text in the request that supports the value
    })).max(15),
  })).min(1).max(6),
  urgency: z.enum(['normalno', 'kmalu', 'nujno']),
  missing: z.array(z.string().max(100)).max(5),
  followUpQuestions: z.array(z.string().max(300)).max(3),
}).strict()
```

It extends the existing `ParseInquirySchema` and uses the same urgency values. Code checks that each `quote` occurs in the customer's text; otherwise the scope item is dropped. This catches invented details cheaply.

City, dates and budget come from the form fields on `povprasevanja`, not from the LLM.

## 6. Common worker contract

```ts
interface Worker<I, O> {
  name: WorkerName
  version: string
  input: z.ZodType<I>
  output: z.ZodType<O>
  access: { reads: readonly Table[]; llm: boolean }
  timeoutMs: number
  retries: number
  maxCostUsd: number
  run(input: I, ctx: WorkerContext): Promise<O>
}

interface WorkerContext {
  jobId: string
  correlationId: string
  povprasevanjeId: string
  signal: AbortSignal
  db: ReadOnlyRepository          // limited to access.reads
  llm?: BudgetedLlmClient         // present only when access.llm is true
}
```

`run-worker.ts` is the only caller and does the following for every worker: check the kill switch, insert or find the run by idempotency key, validate input, apply the timeout, validate output, store status, duration, cost and error code.

**Idempotency key:** `worker name : version : intent ID : intent version : task ID`. A repeated QStash delivery finds the completed run and returns its result.

**Limit of the read restriction.** `ReadOnlyRepository` is enforced in code: workers receive no Supabase client, and a lint rule forbids importing `supabase-admin` in `workers/`. PostgreSQL itself does not enforce it, because the server uses one service role. A separate database role is a possible later step.

## 7. The eight workers

| Worker | Reads | LLM | Timeout | Retries | Cost limit | Phase |
|---|---|---|---|---|---|---|
| Location | `povprasevanja`, `service_areas`, `obrtnik_profiles` | No | 5 s | 2 | 0 | 3 |
| Verification | `obrtnik_profiles`, `verifications` | No | 5 s | 2 | 0 | 3 |
| Availability | `obrtnik_profiles`, `obrtnik_availability`, `lead_assignments` | No | 3 s | 2 | 0 | 3 |
| Matching | `obrtnik_profiles`, `obrtnik_categories`, results of the first three | No | 10 s | 2 | 0 | 3 |
| Pricing | `ponudbe`, `obrtnik_profiles` | No | 5 s | 2 | 0 | 3 |
| Evidence | Run results | Optional | 10 s | 1 | 0.005 USD | 4 |
| Scheduling | `obrtnik_availability`, `ponudbe`, calendar free/busy | No | 10 s | 2 | 0 | 6 |
| Project Coordination | `intent_tasks`, dependencies, child requests | No | 10 s | 2 | 0 | 6 |

### Location
- **One responsibility:** resolve the request's position and the distance to each provider.
- **In:** `{ povprasevanjeId, candidateIds: uuid[] (max 200) }`
- **Out:** `{ origin: { lat, lng, precision: 'address'|'city' } | null, distances: [{ obrtnikId, km: number|null, withinRadius: boolean|null }] }`
- **On failure:** `origin: null`; the candidate is marked `location_unknown`. Unknown is never treated as zero distance or as in range, unlike today.

### Verification
- **One responsibility:** report the verification state and its evidence.
- **In:** `{ obrtnikIds }`
- **Out:** `[{ obrtnikId, state: 'verified'|'pending'|'none', method: 'admin'|'ajpes'|'unrecorded', verifiedAt: string|null }]`
- `unrecorded` covers the 18 providers whose flag has no stored evidence. It never sets `is_verified`. A new AJPES lookup is a separate administrator action.

### Availability
- **One responsibility:** state whether a provider can take a request in the wanted period.
- **In:** `{ obrtnikIds, from: date|null, to: date|null }`
- **Out:** `[{ obrtnikId, status: 'available'|'unavailable'|'unknown', reasons: string[] }]`
- Without a weekly schedule the result is `unknown`, not `available`.

### Matching
- **One responsibility:** filter and score candidates.
- **In:** `{ intentTaskId, categoryId, distances, availability, verification }`
- **Out:** `[{ obrtnikId, decision, rank, qualityScore, tierMultiplier, finalScore, components: ScoringReason[], exclusionCodes }]`
- Uses the current weights. Returns excluded providers with reasons. An empty result is a valid answer and leads to manual review.

### Pricing
- **One responsibility:** give a price range based on recorded offers.
- **In:** `{ categoryId, region }`
- **Out:** `{ basis: 'market'|'rule_of_thumb'|'none', sampleSize, min, median, max, periodFrom, periodTo }`
- `market` needs at least 5 offers. With one offer in the database the answer today is `rule_of_thumb`, taken from `lib/agent/skills/pricing-rules.ts` and shown as such. It never produces a binding price.

### Evidence
- **One responsibility:** store the facts behind a decision and create a readable explanation.
- **In:** `{ jobId, scoreIds }` **Out:** `{ scoreId, evidenceCount, explanation }[]`
- The explanation comes from a template. An LLM may only rephrase it, and only if every number and name in the result also occurs in the input (document 05).

### Scheduling
- **One responsibility:** propose up to three common time slots.
- **In:** `{ ponudbaId, from, to, durationMinutes }` **Out:** `{ slots: [{ start, end }] }`
- Only proposes. Confirmation is a level 2 action through the existing calendar route. `lib/jobs/workers/agentSchedulePropose.ts` is the starting point.

### Project Coordination
- **One responsibility:** determine which tasks may start next.
- **In:** `{ intentId }` **Out:** `{ ready: uuid[], blocked: [{ taskId, waitingFor: uuid[] }], cycle: boolean }`
- Creates nothing. A child request is created only after customer approval, through the existing request logic.

## 8. Errors and retries

| Code | Meaning | Retry |
|---|---|---|
| `INVALID_INPUT`, `INVALID_OUTPUT` | Contract violated | No (LLM output: one repair attempt) |
| `TIMEOUT`, `DEPENDENCY_UNAVAILABLE` | Temporary | Yes, by QStash with backoff |
| `BUDGET_EXCEEDED`, `DISABLED`, `FORBIDDEN` | Governance decision | No |
| `NOT_FOUND` | Request deleted | No |

Permanent errors return HTTP 200 to QStash after the run is stored as `failed`; otherwise QStash would keep retrying. When a worker fails permanently, the planner continues with `unknown` for that input. If Matching fails, the engine stops and the existing distribution remains in effect.

## 9. Logging

Each run stores: correlation ID, worker, version, attempt, status, start, end, tokens, cost, model and error code. Logs contain IDs and codes only, never customer text or contact details.
