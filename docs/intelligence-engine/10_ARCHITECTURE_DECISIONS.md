# 10 · Architecture Decisions

Status of all decisions: **proposed**, to be accepted by the owner. Finding IDs refer to document 01.

## ADR-01 · Anchor on `povprasevanja`, not `tasks`
- **Decision:** `povprasevanja.id` is the root of every intent and event.
- **Alternatives:** `tasks` (as `CLAUDE.md` describes); `service_requests`.
- **Reason:** all 21 real requests are in `povprasevanja`; the other two tables are empty, and their engines are defective or do not match the schema.
- **Consequence:** `CLAUDE.md` should be corrected in a separate change.

## ADR-02 · PostgreSQL for both graphs
- **Decision:** a view for resources, tables and events for explorations.
- **Alternatives:** Neo4j or a similar database; Apache AGE; a stored general edge table.
- **Reason:** all required queries need at most three joins. RLS, backups and transactions stay in one place.
- **Review when:** two of the thresholds in document 02, section 7 are reached.

## ADR-03 · Extend the queue, do not add an orchestrator
- **Decision:** planner and workers run as QStash jobs in `lib/jobs`.
- **Alternatives:** LangGraph; Temporal, Inngest or Vercel Workflow; the message-bus agents; pgmq, which is installed in the database.
- **Reason:** the queue works, is signed and is in use. The first version is one linear job.
- **Consequence:** deduplication and stored run state must be added.
- **Review when:** Phase 6 needs long waits between dependent steps.

## ADR-04 · Code decides, the LLM interprets
- **Decision:** scoring, filtering, prices and state changes are deterministic.
- **Alternatives:** LLM ranking, as in `lib/agent/liftgo-agent.ts`.
- **Reason:** results can be reproduced, tested and explained, cost almost nothing, and provider texts cannot manipulate the ranking.
- **Consequence:** the LLM matching behind `/api/agent/match` is replaced later, with the same response format.

## ADR-05 · Workers run in one job at first
- **Decision:** a linear sequence inside the planner job until Phase 6.
- **Alternatives:** one job per worker from the start.
- **Reason:** the first five workers are short database reads. Parallel jobs would add coordination errors without a benefit.
- **Consequence:** the total time limit is shared; contracts are already separate, so the change later is small.

## ADR-06 · Extend `agent_jobs`, `hitl_approvals` and `ai_usage_logs`
- **Decision:** additive columns instead of `agent_runs`, `approval_requests` and `ai_usage_ledger`.
- **Alternatives:** three new tables.
- **Reason:** same purpose; the first two are empty. Parallel tables would repeat the duplication that the audit found.
- **Consequence:** two RLS areas must be tightened; `agent_jobs.user_id` becomes nullable.

## ADR-07 · Worker permissions in code
- **Decision:** typed registry, no `agent_permissions` table.
- **Alternatives:** a table with an admin interface.
- **Reason:** a permission change is a security change and needs review and tests. A table would allow changes during operation without either. Switching off is still possible through `agent_flags`.

## ADR-08 · No level 3 capability
- **Decision:** the engine cannot start payments, refunds, escrow releases or dispute decisions, not even with approval.
- **Alternatives:** level 3 with administrator approval inside the engine.
- **Reason:** existing flows are responsible for this, and the escrow base is currently inconsistent (F-02, F-03).

## ADR-09 · Evidence before recommendation
- **Decision:** scores and evidence are stored in one transaction before anything is shown.
- **Alternatives:** best-effort logging, as today.
- **Reason:** a trail with gaps does not help in a dispute.
- **Consequence:** if storage fails, there is no recommendation. The normal distribution continues.

## ADR-10 · Paid tier stays, but separately visible
- **Decision:** store `quality_score` and `tier_multiplier` separately.
- **Alternatives:** remove the multiplier; leave it hidden in the score.
- **Reason:** changing the business model is not part of this task, but the effect must be traceable.
- **Open:** legal advice on informing customers.

## ADR-11 · One LLM provider behind a stable interface
- **Decision:** Anthropic only in the first phases. Callers name a task, not a model.
- **Alternatives:** several providers immediately; extending `lib/ai/providers.ts`; an external gateway.
- **Reason:** AI is not required for submission, so a second provider brings little and costs evaluation and contracts.

## ADR-12 · Phase 0 before Phase 1
- **Decision:** baseline, CI and the removal of dangerous tools come first; matching is repaired before Phase 3.
- **Alternatives:** start directly with intents.
- **Reason:** F-01 and the schema drift would make every later result unreliable.

## ADR-13 · Shadow mode until Phase 5
- **Decision:** no visible effect before evidence and approvals exist.
- **Alternatives:** show recommendations from Phase 3.
- **Reason:** protects the working product and gives real comparison data.
- **Consequence:** benefits become visible later.

## ADR-14 · A cron job starts planning at first
- **Decision:** a scheduled job finds new requests without an intent.
- **Alternatives:** `enqueue` in the request routes; a database trigger with `pg_net`.
- **Reason:** respects the rule not to modify existing `/api/*` routes, cannot affect submission, and also catches missed requests.
- **Consequence:** a delay of up to about five minutes, which is irrelevant in shadow mode. Before Phase 5, decide whether a direct call is needed.

## ADR-15 · Anonymous requests are supported up to the recommendation
- **Decision:** intents and recommendations work without an account. Level 2 needs a signed-in person or an administrator.
- **Alternatives:** ignore anonymous requests; approval by email link.
- **Reason:** 20 of 21 requests are anonymous. An approval link is a sign-in method and needs its own security design.
