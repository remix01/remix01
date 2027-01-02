# 08 · Implementation Roadmap

Status: proposal. No phase has started.

## 1. Overview

| Phase | Content | Complexity | Risk | Depends on |
|---|---|---|---|---|
| **0** | Stabilisation (added to the brief) | Medium | Medium | – |
| **1** | Foundation and structured intents | Medium | Low | 0A |
| **2** | Dual Graph | Low | Low | 1 |
| **3** | Planner and workers | High | Medium | 0, 2 |
| **4** | Evidence and scoring | Medium | Medium | 3 |
| **5** | Governance and approvals | High | High | 4 |
| **6** | Multi-service projects | High | High | 5 |
| **7** | LLM Router and advanced automation | Medium | Medium | 4, measured need |

**Why Phase 0 was added.** Matching returns nothing in production, and the schema in the repository is not the schema in production. Building on that would produce an engine that explains empty results.

Phases 1 to 4 run in **shadow mode**: the engine calculates and stores, but customers and providers see no difference. Each phase is a separate pull request series with its own feature flag.

Complexity: *low* is a few files with one additive migration; *medium* several modules; *high* touches several flows and needs concurrency tests.

## 2. Phase 0 · Stabilisation

**Objective:** a reliable base. Each item is a separate small pull request and needs approval, because it changes existing code.

| Part | Work | Findings |
|---|---|---|
| **0A · Required before Phase 1** | Schema baseline from the live database; CI with typecheck, lint and tests; remove code tools from `support_agent`; ownership checks in AI tools | B, K, F-06 |
| **0B · Required before Phase 3** | Correct the matching query; store coordinates of requests; replace `.catch()` on query builders; add a deduplication ID to `enqueue()` | F-01, H |
| **0C · Payments, independent of the engine, urgent** | Apply the pending commission migration; repair webhook claims; stop the database escrow job; decide which escrow schema is valid | F-12, F-04, F-03, F-02 |
| **0D · Access, separately approved** | `hitl_approvals` policies; public columns of `obrtnik_profiles`; direct updates of `ponudbe`; ownership check in `GET /api/povprasevanje`; manual approval of providers | F-05, F-08, F-09, F-07, F-10 |

- **Components to reuse:** `accept_ponudba` pattern, `geocodeLocation()`, existing contract tests.
- **Files likely modified:** `lib/agents/matching/smartMatchingAgent.ts`, `lib/marketplace/liquidityEngine.ts`, `app/api/cron/leads-retry/route.ts`, `lib/ai/tools.ts`, `lib/jobs/queue.ts`, both request routes, `lib/stripe/eventProcessing.ts`.
- **New files:** `.github/workflows/ci.yml`, baseline migration.
- **Database changes:** pending commission migration; `status` and `failed_at` on `event_processing_log`; policy changes in 0D.
- **Dependencies:** decision by the owner on the escrow schema.
- **Security:** 0D must first find every client that reads the affected columns.
- **Tests:** matching against a real schema; webhook that fails first and succeeds on retry; RLS tests per role.
- **Acceptance:** a test request with a category and city returns a non-empty ranked list on a preview database; CI blocks a failing pull request; no `42703` errors in production for seven days.
- **Rollback:** revert the individual pull request. Policy changes come with the previous definition.
- **Complexity / risk:** medium / medium (0C and 0D high).

**Note on 0B:** repairing the matching query also activates code that has never run in production. Before the merge, check who calls it, and switch off `matching.enabled` until the result has been reviewed.

## 3. Phase 1 · Intelligence Foundation and structured intents

- **Objectives:** every new request gets a validated, stored intent within one minute, without affecting submission.
- **Reuse:** queue, `agent_jobs`, `ParseInquirySchema`, `ai-guard`, `agent_flags`, `provider-pool`.
- **Files likely modified:** `lib/jobs/queue.ts` and `processor.ts` (job type `intel_plan`); one `enqueue` call in each of the two request routes. The response of the routes does not change.
- **New files:** `lib/intelligence/contracts/*`, `planner/extract-intent.ts`, `llm/client.ts`, `governance/budget.ts`, `orchestration/run-worker.ts`, `run-intent.ts`.
- **Database:** `service_intents`, `intent_tasks`, additions to `agent_jobs` and `ai_usage_logs`, `reserve_intent_budget()`.
- **Dependencies:** 0A.
- **Security:** personal data removed before the LLM call; no tools; flag off by default.
- **Tests:** contract, budget under parallel calls, duplicate delivery, LLM failure, evaluation set.
- **Acceptance:** intents for at least 95 % of new requests; category correct in at least 90 % of the evaluation set; submission time not measurably changed; average cost below 0.01 USD per request.
- **Rollback:** `intel.enabled` off. Tables stay.
- **Complexity / risk:** medium / low.

"Do not modify `/api/*` routes" is a project rule. The single `enqueue` call needs an explicit exception. Alternative without a route change: a cron job every five minutes that finds requests without an intent. It is slower, but leaves the routes untouched and also catches lost jobs. **Recommendation: start with the cron job.**

## 4. Phase 2 · Dual Graph

- **Objectives:** connect existing resources and explorations through stable IDs.
- **Reuse:** existing foreign keys.
- **Files likely modified:** none in existing flows.
- **New files:** `lib/intelligence/graphs/resource-graph.ts`, `exploration-graph.ts`.
- **Database:** `exploration_events`, view `resource_graph_edges`.
- **Dependencies:** Phase 1.
- **Security:** view and events available to the server only; no personal data in payloads.
- **Tests:** view against sample data; duplicate events; append-only behaviour.
- **Acceptance:** the full history of a request comes from one query below 100 ms; no event without a valid anchor at the time of writing.
- **Rollback:** stop writing events; drop the view.
- **Complexity / risk:** low / low.

## 5. Phase 3 · Planner and workers

- **Objectives:** Location, Verification, Availability, Matching and Pricing run in order and produce a proposal, in shadow mode.
- **Reuse:** `matchPartnersForRequest()`, its weights and the scoring contract.
- **Files likely modified:** `smartMatchingAgent.ts` (split loading data from pure scoring, and return exclusions; the exported function keeps its signature).
- **New files:** `lib/intelligence/workers/*`, `planner/plan.ts`, `planner/decompose.ts`.
- **Database:** none beyond Phase 2; coordinates in `service_areas` come from normal provider data entry.
- **Dependencies:** 0B; provider categories and cities completed.
- **Security:** read-only repository; import rules.
- **Tests:** each worker with unknown data, timeouts and empty lists; scoring regression against the previous formula.
- **Acceptance:** all candidates are either ranked or excluded with a reason; an administrator agrees with the first recommendation in at least 80 % of 30 reviewed cases.
- **Rollback:** `intel.worker.*` off.
- **Complexity / risk:** high / medium.

## 6. Phase 4 · Evidence and scoring

- **Objectives:** every recommendation can be explained and recalculated.
- **Reuse:** `ScoringReason`, `lead_assignments.responded_at` for measured response time.
- **Files likely modified:** administrator request page (new section, existing design). This needs approval, because it is a UI addition.
- **New files:** `lib/intelligence/evidence/*`, replay script, admin route.
- **Database:** `recommendation_scores`, `recommendation_evidence`, append-only triggers, function for the joint write.
- **Dependencies:** Phase 3; legal advice on ranking and retention.
- **Security:** administrator access only.
- **Tests:** replay of all stored runs; missing evidence blocks the recommendation.
- **Acceptance:** 100 % of recommendations have evidence; replay gives identical scores and ranks; unknown facts are never shown as values.
- **Rollback:** hide the admin section; keep the tables.
- **Complexity / risk:** medium / medium.

## 7. Phase 5 · Governance and approvals

- **Objectives:** first visible effect. A customer sees recommended providers and approves sending.
- **Reuse:** `hitl_approvals`, `lead_assignments`, `workerBroadcast`, SLA cron.
- **Files likely modified:** customer request page (approval panel), `lead-response-sla` only if needed.
- **New files:** `lib/intelligence/governance/approvals.ts`, internal API route for decisions.
- **Database:** additions to `hitl_approvals`, `decide_approval()`, `consume_approval()`.
- **Dependencies:** 0D, Phase 4, answers to the open questions in document 06.
- **Security:** highest attention: identity, expiry, single use, payload hash.
- **Tests:** foreign user, expired, changed payload, two parallel executions.
- **Acceptance:** no level 2 action without a valid approval; zero level 3 calls; pilot with one category and at least 20 requests.
- **Rollback:** `intel.dispatch` off; the existing distribution continues.
- **Complexity / risk:** high / high.

## 8. Phase 6 · Multi-service projects

- **Objectives:** one project with several trades, order and dates.
- **Reuse:** existing request flow for each part; calendar module.
- **Files likely modified:** request pages; `lib/mcp/calendar.ts` for free/busy data.
- **New files:** Scheduling and Project Coordination workers, dependency rules.
- **Database:** `intent_task_dependencies`; use of `child_povprasevanje_id`.
- **Dependencies:** Phase 5; real demand for combined projects.
- **Security:** each part has its own approval; a provider sees only their part.
- **Tests:** cycles, cancellation of one part, delay, partial completion.
- **Acceptance:** three pilot projects with at least two trades; no part starts before its predecessor.
- **Rollback:** new projects off; existing child requests continue as normal requests.
- **Complexity / risk:** high / high.

## 9. Phase 7 · LLM Router and advanced automation

- **Objectives:** choose provider and model by measured quality and cost; possibly fewer approvals for low-risk cases.
- **Reuse:** interface from Phase 1, installed AI SDK.
- **Files likely modified:** `lib/intelligence/llm/*`; existing AI routes one at a time.
- **New files:** further adapter, evaluation script.
- **Database:** none.
- **Dependencies:** measured need (document 07) and enough outcome data.
- **Security:** data processing agreement for each provider; level 3 stays excluded.
- **Tests:** evaluation set per model, provider outage.
- **Acceptance:** no loss of quality on the evaluation set and a measured benefit.
- **Rollback:** route table back to the previous model.
- **Complexity / risk:** medium / medium.

## 10. Stop criteria

Pause and review if one of these occurs:
- The share of submitted requests falls after a release.
- Engine cost exceeds the daily limit on two days in a week.
- A recommendation contains a wrong fact.
- After Phase 4, administrators agree with fewer than 60 % of first recommendations.

## 11. An honest note on value

With 18 providers and 21 requests, the limiting factor is currently supply, complete provider data and signed-in customers, not matching intelligence. Phases 0 and 1 are worthwhile now because they repair the core and improve data. Phases 5 to 7 should start only when the volume makes manual handling a real burden.
