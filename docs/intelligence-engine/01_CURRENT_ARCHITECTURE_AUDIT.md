# 01 · Current Architecture Audit

Status: audit only, nothing was changed. Audited commit `889cfde`, live database `whabaeatixtymbccwigu`, 24 December 2026.

## How to read this document

Every finding carries one of these labels:

| Label | Meaning |
|---|---|
| **LIVE** | Seen in the live database catalog, in aggregate row counts, or in production runtime logs |
| **CODE** | Read directly in the repository at the audited commit |
| **INFERRED** | Follows from LIVE and CODE facts, but was not executed |

Live access was read-only and limited to catalog data and counts. No customer rows were read. No test suite, build or lint was run.

## 1. Summary

LiftGO is a Next.js app on Vercel with Supabase, Stripe, QStash and Upstash Redis. The core request flow (`povprasevanja` → `ponudbe` → `accept_ponudba`) is sound and was repaired recently. Around it sits a large amount of code that has never run with real data or that cannot run against the live schema.

Three facts shape the whole design:

1. **The working entity is `povprasevanja`, not `tasks`.** `povprasevanja` has 21 rows; `tasks` and `service_requests` have none. `CLAUDE.md` says otherwise.
2. **Code, migration files and live schema have drifted apart.** Matching, escrow and commission transfers all query columns that do not exist live.
3. **Most of what an intelligence layer needs already exists in part.** It is mostly not connected, not working or not recorded.

### Critical and high findings

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| F-01 | Critical | Matching cannot return a result: it selects `profiles.lat` and `profiles.lng`, which do not exist | CODE + LIVE |
| F-02 | Critical | Escrow code and the live `escrow_transactions` table have different columns and statuses | LIVE (production error) |
| F-03 | Critical, latent | A database job marks escrow holds as released without calling Stripe | LIVE |
| F-04 | Critical | A Stripe webhook event that fails once is never processed again | CODE + LIVE |
| F-05 | Critical, latent | Any signed-in user can approve any unassigned `hitl_approvals` request | LIVE |
| F-06 | High | The user-facing `support_agent` has code-execution and file-edit tools | CODE |
| F-07 | High, latent | `GET /api/povprasevanje` reads all requests with the service role for any signed-in user | CODE + LIVE |
| F-08 | High | `obrtnik_profiles` exposes phone, Stripe IDs and `blocked_reason` to anonymous visitors | LIVE |
| F-09 | High | A naročnik can directly change the price and status of offers on their own request | LIVE |
| F-10 | High | An LLM activates and deactivates provider profiles without human review | CODE |
| F-11 | High | `/api/agent/match` always returns 403 | CODE |
| F-12 | High | The commission transfer retry job fails every hour | LIVE (production error) |

"Latent" means the tables involved are empty, or another defect currently prevents the damage.

## A. Project structure

- 1,569 tracked files, about 185 `route.ts` files, about 50,600 lines in `lib/`. CODE
- Actual versions: Next.js 16.2.6, React 19.2.3, Tailwind 3.4, zod 3.24. `CLAUDE.md` says Next.js 15 and Tailwind 4. CODE
- `CLAUDE.md` mentions XState and `lib/supabase/admin.ts`. XState is not a dependency, and the admin client is `lib/supabase-admin.ts` (plus `createAdminClient` in `lib/supabase/server.ts`). CODE
- `docs/` holds about 130 older status documents, many of which contradict the code.

**Modules with no importers** (CODE):

| Module | Note |
|---|---|
| `lib/ai/patterns/*`, `lib/ai/extended-orchestrator.ts` | Presented in `CLAUDE.md` as "AI Agent Patterns v2.0" |
| `lib/agents/init.ts` and the seven message-bus agents it would register | `initializeAgents()` is never called from the app |
| `lib/agent/tool-router.ts`, `lib/agent/orchestrator.ts` | |
| `lib/guards/state-machine-guard.ts` | Listed in `CLAUDE.md` as critical |
| `lib/services/matching.ts` | Older scorer |

## B. Database schema and migrations

### Drift
- 98 files in `supabase/migrations`, some sharing version prefixes and some without a version. The live history has different versions and names, for example `20260329084729 remote_schema`. **A migration file in the repository does not prove that the change is live.** LIVE
- Current example: `20261222_commission_logs_missing_columns.sql` is merged but not applied. Production still logs `column commission_logs.transfer_attempts does not exist`: 39 times between 22 and 24 December. LIVE
- The migrations of 23 and 24 December are applied. LIVE

### Tables the code uses that do not exist live
`escrows`, `sandbox_sessions`, `sandbox_executions`, `idempotency_keys`, `appointments`, `locations`, `device_tokens`, `audit_log`, `audit_logs`, `messages`, `conversations`, `disputes`, `onboarding_state`, `notification_logs`, `lead_audit_log`, `platform_settings`, `semantic_cache`, `portfolio`, `obrtnik_portfolio`, `partner_insights`, and others. The functions `get_ratings_summary` (`app/page.tsx:115`) and `match_semantic_cache` are also missing. LIVE

Consequences: HTTP idempotency (`lib/idempotency/withIdempotency.ts`) has no storage, and the semantic AI cache never hits. INFERRED

### Row counts
| Table | Rows | Note |
|---|---|---|
| `povprasevanja` | 21 | 20 `preklicano`, 1 `v_teku`; 20 have no `narocnik_id`; 20 have no `category_id`; none has coordinates |
| `ponudbe` | 1 | |
| `obrtnik_profiles` | 18 | All `is_verified`; 8 available; 9 with a city; 1 with an hourly rate; none with a rating or certificate |
| `verifications` | 0 | No stored evidence exists for the 18 verified flags |
| `categories` / `obrtnik_categories` | 23 / 9 | |
| `ai_usage_logs` | 151 | Total recorded cost about 0.44 USD |
| `tasks`, `service_requests`, `lead_assignments`, `matching_logs`, `agent_matches`, `agent_jobs`, `hitl_approvals`, `event_outbox`, `event_log`, `service_areas`, `obrtnik_availability`, `ocene`, all `escrow_*` | 0 | |

Two conclusions follow. The marketplace is small, so scale is not a present problem. The provider data needed for good recommendations is mostly missing.

### Missing or weak relationships
- `matching_logs.request_id` and `top_partner_id` are `text` without foreign keys. LIVE
- `ai_usage_logs` has no request, run or intent ID; `inquiry_id` points to the legacy `inquiries`. LIVE
- `service_requests` has no link to `povprasevanja`, although `taskOrchestrator` selects `povprasevanje_id`. LIVE + CODE
- `povprasevanja` has both `obrtnik_id` and `assigned_to`. `obrtnik_profiles` has both `plan_type` and `subscription_tier`, and both `category_id` and the `obrtnik_categories` join table. LIVE
- There are two review tables, `ocene` and `obrtnik_reviews`, both with triggers that recompute the average. LIVE

## C. API routes and server actions

- The public form posts to `/api/povprasevanje` or `/api/povprasevanje/public`. Both validate input, geocode the city and insert into `povprasevanja` with the service role. CODE
- `geocodeLocation()` returns coordinates, but only the city name is stored (`app/api/povprasevanje/route.ts:218`). CODE + LIVE
- Both routes create a new category when the service name is unknown, so visitors can add active rows to `categories`. CODE
- **F-07.** The `GET` handler in `app/api/povprasevanje/route.ts` checks only that a user is signed in, then lists all requests through `supabaseAdmin`. It also embeds the relation `obrtniki`, which does not exist live, so the query should fail today. Repairing the query without adding an ownership check would expose customer data. CODE + LIVE
- `/api/tasks` uses `service_requests` and accepts offers with separate updates (lines 99–120) instead of the atomic `accept_ponudba`. CODE

## D. AI implementations

### What is in use
| Component | Role |
|---|---|
| `lib/ai/orchestrator.ts` `executeAgent()` | Main tool loop: tier check, quota, cache, RAG, model choice, usage log |
| `lib/model-router.ts` | Chooses between two models of one provider using length and keywords; holds the cost table |
| `lib/ai/provider-pool.ts` | Shared Anthropic client |
| `lib/ai/providers.ts` | Multi-provider chat, search and vision; used by three admin routes |
| `lib/ai/langgraph.ts` | One-node OpenAI graph behind `/api/ai/langchain`; logs zero tokens and zero cost |
| `lib/ai/ai-guard.ts` | Circuit breaker, timeouts and fallbacks |
| `lib/ai/ai-security-middleware.ts` `validateAIRequest()` | Sign-in, rate limit, tier and quota |
| `lib/ai/structured-output.ts` | Zod output schemas, including `ParseInquirySchema` |

### Findings
- **F-06.** `lib/ai/tools.ts:223` gives `support_agent` the tools `execute_code_in_sandbox` and `edit_file_fastapply`. The `default` set (line 230) also contains code execution. A customer support chat needs neither. CODE
- `get_task_details` (`tools.ts:100`) reads any task by ID with the service role and does not check ownership. RAG context is also not limited to the calling user. CODE
- `get_market_price_range` filters on status `accepted` (`tools.ts:116`); the live value is `sprejeta`. It can never return data. CODE + LIVE
- **F-11.** `/api/agent/match` calls `runRouteGuardrails('agent.match', …)`. That name is not in the permission registry (`lib/agent/permissions/index.ts`), and unknown names are refused. `components/liftgo/AgentMatchResults.tsx` and `components/dashboard/stranka/InstantMatchPanel.tsx` call this route. CODE
- The guardrail layer cannot pass any tool call. The permission registry uses names such as `escrow.release`, while the schema guard uses `releaseEscrow`. No name exists in both. It fails closed, which is safe but unusable. CODE
- The injection guard rejects ordinary text: its command pattern matches brackets, `&` and `;` (`lib/agent/guardrails/injectionGuard.ts`). CODE
- `lib/agent/liftgo-agent.ts` lets an LLM choose and score providers and return a price. The parsed answer is returned without checking that the provider IDs were in the candidate list. Its cost is not logged. CODE
- **F-10.** `/api/cron/leads-auto-process` asks an LLM for `APPROVE` or `REJECT` and sets `profile_status` to `active` or `inactive`. The provider's own description is part of the prompt. It does not set `is_verified`. CODE
- `/api/ai/parse-inquiry` skips the quota check (`skipQuotaCheck: true`), as does `/api/agent/match`. CODE
- Usage is logged only after success, so timeouts and failures cost money without a record. CODE
- `emitAITelemetry()` states that unknown columns are silently ignored. PostgREST rejects the insert instead, and the returned error is not checked. Any future caller that passes `requestId`, `provider`, `endpoint` or `error` loses the whole row. CODE + LIVE

### Duplicates
Four matching implementations: `smartMatchingAgent.ts` (current), `services/matching.ts` (unused), `task-engine/scoring.ts` (UI panels) and `agent/liftgo-agent.ts` (LLM).

Four quota definitions: 10/100 in the database, 20/200/500 in `lib/agents/ai-router.ts`, 10/100 in `CLAUDE.md`, plus a counter that both a trigger and the code increment. The database function gives an `elite` user the `start` limit. LIVE + CODE

## E. Task Engine

There are three separate engines. Only the last one holds data.

| Engine | Tables | State |
|---|---|---|
| SQL task engine: `claim_task`, `accept_task`, `start_task`, `complete_task` and `lib/task-engine` | `tasks`, `task_locks`, `task_events`, `task_sla` | Empty; claiming should fail (below) |
| `lib/services/taskOrchestrator.ts` | `service_requests` | Empty; selects columns and writes statuses that the live table does not have |
| Marketplace flow with `lib/state/povprasevanja-status.ts` and `accept_ponudba` | `povprasevanja`, `ponudbe`, `lead_assignments` | **In use** |

Defects in the SQL engine:
- The trigger function `prevent_double_claim` reads `NEW.id` on `task_locks`, which has no `id` column, so every claim should raise an error. INFERRED from LIVE
- `start_task`, `complete_task` and `accept_task` write an event and return success without checking that a row changed. LIVE
- `taskOrchestrator` queues `release_escrow` automatically when a task completes (`taskOrchestrator.ts:303`). Any intelligence layer must not trigger this path. CODE

**Reference pattern to copy:** `accept_ponudba` checks `auth.uid()`, locks both rows, validates state and then updates. LIVE

## F. Authentication and RLS

### Sound
- `proxy.ts` protects dashboards. `lib/admin-auth.ts` `requireAdmin()` checks an active `admin_users` row.
- Triggers block users from changing their own tier, verification or rating.
- The task and escrow functions are callable by the service role only (24 December migration).

### Findings
- **F-05.** The policies `approver_can_view` and `approver_can_decide` allow access when `approver_id IS NULL`. `createHITLRequest()` always inserts `approver_id: null` (`lib/ai/patterns/human-in-the-loop.ts:100`). LIVE + CODE
- **F-08.** The policy "Public can view obrtnik_profiles" uses `true` for `anon`, with SELECT on 51 columns including `phone`, `stripe_account_id`, `stripe_customer_id`, `blocked_reason` and lead counters. LIVE
- **F-09.** "Narocniki can update ponudbe status" limits rows but not columns, so `price_estimate` and `status` can be changed directly, bypassing `accept_ponudba`. An obrtnik can also set the status of their own offer. LIVE
- Two definitions of admin exist: `profiles.role = 'admin'` in some policies and `admin_users` in others. The `verifications` policy compares the wrong `admin_users` column. LIVE
- Providers can edit `response_time_hours`, `certificate_urls`, `max_active_leads` and `daily_lead_limit` themselves. The first is a scoring input. LIVE
- `narocnik_placila` is a SECURITY DEFINER view readable by `anon`. Functions such as `get_user_role` accept any user ID from `anon`. LIVE
- `POST /api/escrow/create` does not check sign-in. Its rate limit is keyed on an email supplied by the caller. CODE

## G. Payments and escrow

- **F-02.** The code expects `partner_id`, `amount_total_cents`, `commission_cents`, `release_due_at` and the statuses `pending`, `paid`, `releasing`, `released`. The live table has `hold_id`, `task_id`, `user_id`, `amount`, `type` and the statuses `pending`, `processing`, `completed`, `failed`, `reversed`. Production logs `column escrow_transactions.release_due_at does not exist` at every nightly run. LIVE

  Effect: escrow cannot be created or released through the app. `create` cancels its PaymentIntent when the insert fails.
- **F-03.** The pg_cron job `escrow-auto-release` (02:30) sets `escrow_holds.status = 'released'` and records a completed release. It makes no Stripe call. `escrow_holds` is empty, so no money is affected today. LIVE
- **F-04.** `releaseStripeEventClaim()` writes `status` and `failed_at` to `event_processing_log`, which has neither column. After a handler failure the claim stays, Stripe retries, the retry is treated as a duplicate and answered with 200. A failed subscription event is lost. CODE + LIVE
- **F-12.** See section B.
- There are three webhook entry points: `/api/webhooks/stripe`, `/api/payments/webhook` and the edge function `stripe-webhook`. CODE + LIVE
- `lib/jobs/workers/stripeRelease.ts:48` creates a refund without an idempotency key. CODE

Payments are outside the scope of the intelligence engine. They are listed here because any automation that touches them would sit on a broken base.

## H. Cron and background processing

| Mechanism | State |
|---|---|
| Vercel Cron | 13 jobs in `vercel.json` |
| pg_cron | 8 jobs; escrow auto-release exists in both systems |
| QStash | `lib/jobs/queue.ts` → signed `/api/jobs/process` → `lib/jobs/processor.ts` |
| Outbox | `lib/events/outbox.ts`, polled every 15 minutes |

- **QStash is the best host for workers.** It has typed job names, signature verification and three retries. Missing: a deduplication ID, payload validation and stored run state. CODE
- `EventBus.emit()` stores the event in the outbox *and* dispatches it immediately, so handlers run twice unless they are idempotent. `dispatchHandlers()` uses `Promise.allSettled`, so failures never reach the outbox retry logic. CODE
- The outbox claim checks for an error but not for the number of updated rows, so two pollers can both process an event. A row stuck in `processing` is never picked up again. CODE
- `withCronGuard` continues without a lock when Redis is unavailable. The message of commit `aa5a99a` says that Redis was unreachable in production at that time; this was not checked independently. CODE
- `liquidityEngine.ts` lines 75, 170 and 186 and `leads-retry/route.ts:125` call `.catch()` on a Supabase query builder. The installed builder implements only `then`, so this throws a TypeError. At line 75 the retry entry is therefore never stored. INFERRED from library source

## I. Logging and monitoring

- Sentry, PostHog, Grafana and structured console logs are present. `alert_log` has 390 rows. LIVE
- Correlation IDs exist in the queue but are not stored in any table.
- `event_log`, `agent_logs` and `matching_logs` are empty, so no recommendation can be reconstructed today. LIVE
- `archive_ai_usage_logs` deletes usage rows older than 90 days, so this table cannot serve as evidence. LIVE

## J. Customer and partner workflows

**Naročnik:** submit → stored as `odprto` → verified providers in the same category are notified by email and push → offers → `accept_ponudba` → `v_teku` → completed → review. A request can also go directly to one provider (`dodeljeno`).

**Obrtnik:** open requests → submit `ponudba` → accepted or rejected.

Gaps:
- Notification uses `obrtnik_profiles.category_id` and ignores both `obrtnik_categories` and location. CODE
- `liquidityEngine.onNewRequest` is called only from `/api/tasks` and the retry cron, not from the public form. Ranked lead assignment is not part of the live flow. CODE
- **F-01.** Even when called, `lib/agents/matching/smartMatchingAgent.ts:230-235` selects `profiles.lat` and `profiles.lng`. The query fails and the function returns no matches. CODE + LIVE
- The scorer multiplies by up to 1.5 for a paid tier, and this is not separated in the stored result. Providers without coordinates skip the distance filter (line 308). Excluded providers are not recorded. CODE
- 20 of the 21 requests are anonymous. Any design that needs a signed-in customer would miss almost all current traffic. LIVE
- `/api/agent/verify` tries to set `is_verified` with the user's own session. The column-protection trigger rejects this, and `ajpes_data` and `ajpes_verified_at` do not exist. Automatic AJPES verification cannot succeed. Its name check also accepts partial matches. INFERRED

## K. Testing

- Three Jest configurations and about 90 test files: contract, unit, integration, escrow, marketplace, security, performance. CODE
- **No workflow runs tests, lint or typecheck.** The workflows cover SLSA publishing, a Vercel notification and an OpenAPI check. CODE
- Tests use mocks, so none caught the schema drift. INFERRED from F-01 and F-02

## L. Deployment and configuration

- Vercel deploys `main` automatically; region `fra1`. `next.config.ts` does not disable TypeScript build errors. CODE + LIVE
- `vercel.json` installs with `--no-frozen-lockfile`, so builds are not fully repeatable. Both `pnpm-lock.yaml` and `package-lock.json` exist. CODE
- Database migrations are not part of deployment. This is the direct cause of the drift in section B. INFERRED
- `lib/env.ts` centralises most variables, but many modules still read `process.env` directly. No secret values were read or recorded in this audit.
- The edge function `github-mcp` is deployed without JWT verification. Its content was not reviewed. LIVE

## Reusable components

| Component | Reuse for |
|---|---|
| `lib/jobs/queue.ts`, `processor.ts`, `/api/jobs/process` | Running the planner and workers |
| `agent_jobs` | Run records |
| `matchPartnersForRequest()` | Matching Worker, after F-01 is fixed |
| `lib/services/matchingScoringContract.ts` | Score and reason types |
| `ParseInquirySchema`, `validateAgentOutput()` | Base of the intent schema |
| `lead_assignments`, `expire_lead_assignment` | Ranked dispatch and escalation |
| `hitl_approvals` | Approvals, after F-05 is fixed |
| `accept_ponudba` | Pattern for sensitive database functions |
| `ai-guard.ts`, `validateAIRequest()`, `agent_flags` | Fallbacks, access control, kill switches |
| `lib/state/povprasevanja-status.ts`, `ponudbe-status.ts` | The only valid state machines |
| `geocodeLocation()`, `lib/mcp/ajpes.ts`, `lib/mcp/calendar.ts` | Location, Verification, Scheduling |

## Scalability limits

None matters at the current volume. In order of likely appearance:
1. Matching loads all available providers and filters them in JavaScript. Move the filters into SQL at a few thousand providers.
2. The outbox handles 50 events per 15 minutes.
3. Quota and lead counters use read-then-write updates, which become unreliable under concurrent use.

## Not verified

- Whether E2B, Morph, Voyage and other optional keys are set in production.
- The contents of the edge functions.
- The security of `/api/sandbox/*` beyond a sign-in check.
- Whether existing tests pass.
