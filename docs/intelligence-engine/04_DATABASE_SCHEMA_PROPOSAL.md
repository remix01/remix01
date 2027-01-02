# 04 · Database Schema Proposal

Status: proposal. **No statement in this document has been executed on any LiftGO database.** The SQL in the appendix was checked only on a temporary, empty PostgreSQL 16 instance with stand-in tables; production runs PostgreSQL 17.

## 1. Result

The brief lists eleven logical entities. Reuse reduces them to **six new tables, one view and additive changes to three existing tables**.

| Entity in the brief | Decision | Reason |
|---|---|---|
| `service_intents` | **New table** | Nothing stores a versioned, structured request |
| `intent_tasks` | **New table** | `tasks` belongs to an unused engine with different meaning |
| `exploration_events` | **New table** | `event_log` has no entity IDs and is written best-effort |
| `resource_relationships` | **View** `resource_graph_edges` | All edges already exist as foreign keys |
| `recommendation_scores` | **New table** | `matching_logs` keeps only the top five, as JSON, without foreign keys |
| `recommendation_evidence` | **New table** | Nothing stores source and verification time |
| `agent_runs` | **Extend `agent_jobs`** | Already has status, payload, tokens, cost and timestamps; 0 rows |
| `agent_permissions` | **Code, not a table** | Permissions must be reviewed and released with the code that uses them |
| `approval_requests` | **Extend `hitl_approvals`** | Same purpose; 0 rows |
| `ai_usage_ledger` | **Extend `ai_usage_logs`** | Same purpose; cost per run is kept in `agent_jobs` |
| `project_dependencies` | **New table** `intent_task_dependencies` | Phase 6 only |

Every change is additive, except one removed `NOT NULL` and five replaced RLS policies. All affected policies are on empty tables.

## 2. Conventions

- UUID primary keys, except high-volume append-only tables, which use `bigint`.
- `timestamptz` everywhere. The existing `tasks` table uses timestamps without a time zone; do not copy this.
- RLS is enabled on every new table. `anon` gets nothing.
- Statuses are `CHECK` constraints, as in the current schema.
- Foreign keys in workflow tables; plain IDs in evidence tables, so that the trail survives deletion.

## 3. New tables

### 3.1 `service_intents` · Phase 1
| Aspect | Detail |
|---|---|
| Purpose | Versioned structured form of one request, plus its AI budget |
| Main columns | `povprasevanje_id`, `version`, `status`, `intent` (jsonb), `missing_fields`, `source`, `source_text_hash`, `model_used`, `prompt_version`, budget columns |
| Primary key / foreign keys | `id` / `povprasevanje_id` → `povprasevanja` (cascade) |
| Indexes | Unique (`povprasevanje_id`, `version`); partial unique: one live version per request |
| Relationships | 1 request : n versions; 1 intent : n tasks |
| RLS | Customer reads their own, without budget columns. Only the server writes |
| Retention | With the request |

If the customer edits the request, `source_text_hash` changes. The old version becomes `superseded` and a new one is created in the same transaction.

### 3.2 `intent_tasks` · Phase 1
| Aspect | Detail |
|---|---|
| Purpose | One unit of work for one trade |
| Main columns | `intent_id`, `position`, `category_id`, `title`, `scope`, `status`, `child_povprasevanje_id` |
| Primary key / foreign keys | `id` / `service_intents` (cascade), `categories`, `povprasevanja` |
| Indexes | Unique (`intent_id`, `position`), `category_id`, partial on `child_povprasevanje_id` |
| RLS | Customer reads through the parent intent |
| Retention | With the intent |

### 3.3 `exploration_events` · Phase 2
| Aspect | Detail |
|---|---|
| Purpose | Append-only history of the Exploration Graph |
| Main columns | `povprasevanje_id`, `intent_id`, `job_id`, `correlation_id`, `event_type`, `subject_type`, `subject_id`, `actor_type`, `dedupe_key`, `payload` |
| Primary key / foreign keys | `id` (bigint) / none, on purpose |
| Indexes | (`povprasevanje_id`, `id`), (`subject_type`, `subject_id`, `id`), unique `dedupe_key` |
| RLS | No client access. Admin reads through server routes |
| Retention | 24 months, to be confirmed by a lawyer |

### 3.4 `recommendation_scores` · Phase 4
| Aspect | Detail |
|---|---|
| Purpose | One row per provider considered, whether recommended, eligible or excluded |
| Main columns | `job_id`, `povprasevanje_id`, `obrtnik_id`, `decision`, `rank`, `quality_score`, `tier_multiplier`, `final_score`, `components`, `exclusion_codes`, `algorithm_version`, `weights_hash` |
| Primary key / foreign keys | `id` / `agent_jobs` (restrict) |
| Indexes | Unique (`job_id`, `intent_task_id`, `obrtnik_id`); by request; by provider |
| RLS | No client access |
| Retention | As `exploration_events` |

Database checks require an exclusion reason for every excluded row, and a rank and score for every recommended row.

### 3.5 `recommendation_evidence` · Phase 4
| Aspect | Detail |
|---|---|
| Purpose | The facts used for one score |
| Main columns | `score_id`, `fact_key`, `fact_value`, `trust`, `source_table`, `source_id`, `source_column`, `observed_at`, `verified_at` |
| Primary key / foreign keys | `id` (bigint) / `recommendation_scores` (restrict) |
| Indexes | Unique (`score_id`, `fact_key`) |
| RLS | No client access |
| Retention | As `recommendation_scores` |

A fact cannot be stored as verified without `verified_at`. The database enforces this.

### 3.6 `intent_task_dependencies` · Phase 6
| Aspect | Detail |
|---|---|
| Purpose | Order between tasks of one project |
| Columns | `intent_id`, `task_id`, `depends_on_task_id`, `kind` |
| Primary key / foreign keys | (`task_id`, `depends_on_task_id`) / two composite keys that keep both tasks in the same intent |
| Indexes | `depends_on_task_id` |
| RLS | Customer reads through the parent intent |
| Retention | With the intent |

Cycles are checked in code before insertion. With at most six tasks this is trivial.

## 4. Extended tables

### `agent_jobs` · Phase 1
- Adds anchors, `correlation_id`, `idempotency_key`, `parent_job_id`, `worker_version`, `attempt`, `error_code` and `deadline_at`.
- `user_id` becomes nullable, because 20 of 21 requests are anonymous.
- The INSERT policy lets users create their own rows today. The replacement keeps this for existing job types, but blocks rows that look like engine runs.
- Retention: 24 months, because scores refer to it.

### `ai_usage_logs` · Phase 1
- Adds `request_id`, `provider`, `endpoint` and `error`. `emitAITelemetry()` already supports these, but the insert fails when they are set.
- `user_id` stays `NOT NULL`. The weekly archive job writes it to `agent_cost_summary`, and allowing nulls could break that job. The cost of anonymous requests is recorded in `agent_jobs`.
- The 90-day deletion stays. This table is for quotas and cost, not for evidence.

### `hitl_approvals` · Phase 5
- Adds `action_type`, `approval_level`, `payload_hash`, `expires_at`, `decided_at`, `consumed_at` and anchors.
- Replaces the policies that let any signed-in user approve. This part should be done in **Phase 0**.
- Decisions go through `decide_approval()`; execution goes through `consume_approval()`. One approval runs one exact payload once.
- Only level 2 exists in the database. The column constraint refuses level 3, and both functions refuse any other level even if the constraint were removed. Administrators are no exception (ADR-08).

## 5. What the database cannot guarantee

- The append-only triggers stop ordinary updates and deletes. They do not stop `TRUNCATE`, a superuser, or server code that deliberately sets the retention switch. For stronger proof, export a daily hash to separate storage.
- The service role bypasses RLS. Server code remains responsible for ownership checks.

## 6. Personal data

- Events, scores and evidence contain IDs and codes, never names, phone numbers, email addresses or free text.
- `service_intents.intent` contains customer text and is deleted with the request.
- After deletion, the remaining IDs no longer lead to a person in the live database. Whether this is sufficient under GDPR is a legal question for review before Phase 4.

## 7. Migration strategy

1. **Baseline first (Phase 0).** Dump the live schema, compare it with the repository, and store one agreed baseline. Without it, no new migration can be trusted.
2. One migration per phase, with a full 14-digit timestamp and a matching `down` script in the pull request.
3. Apply to a Supabase preview branch, run the tests, then regenerate `types/supabase.ts`.
4. Apply to production **before** deploying code that needs it. Code must tolerate the old schema until then.
5. Record the applied version in the pull request.
6. Existing rows need no backfill. Historic requests get no intent.

**Rollback:** turn off the feature flag. Tables can stay, because nothing in the existing flow reads them. Never drop evidence tables as part of a rollback.

## Appendix A · SQL proposals (do not execute)

```sql
-- ============================================================
-- PROPOSAL ONLY. DO NOT EXECUTE. Not a migration file.
-- Each block states the roadmap phase that would introduce it.
-- ============================================================

-- ---------- Phase 1: structured intents ----------
CREATE TABLE public.service_intents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  povprasevanje_id   uuid NOT NULL REFERENCES public.povprasevanja(id) ON DELETE CASCADE,
  version            integer NOT NULL CHECK (version > 0),
  status             text NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft','needs_info','ready','superseded','failed')),
  schema_version     text NOT NULL,
  intent             jsonb NOT NULL,              -- validated ServiceIntent (doc 03)
  missing_fields     text[] NOT NULL DEFAULT '{}',
  source             text NOT NULL CHECK (source IN ('llm','rules','admin','customer')),
  source_text_hash   text NOT NULL,               -- sha256 of title + description
  model_used         text,
  prompt_version     text,
  -- request-level budget, enforced only through reserve_intent_budget()
  llm_calls_limit    integer NOT NULL DEFAULT 4      CHECK (llm_calls_limit >= 0),
  llm_calls_used     integer NOT NULL DEFAULT 0      CHECK (llm_calls_used >= 0),
  cost_limit_usd     numeric(10,6) NOT NULL DEFAULT 0.05 CHECK (cost_limit_usd >= 0),
  cost_reserved_usd  numeric(10,6) NOT NULL DEFAULT 0    CHECK (cost_reserved_usd >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (povprasevanje_id, version)
);
-- at most one live version per request
CREATE UNIQUE INDEX uq_service_intents_live
  ON public.service_intents (povprasevanje_id)
  WHERE status IN ('draft','needs_info','ready');

CREATE TABLE public.intent_tasks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id     uuid NOT NULL REFERENCES public.service_intents(id) ON DELETE CASCADE,
  position      integer NOT NULL CHECK (position >= 0),
  category_id   uuid REFERENCES public.categories(id),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  scope         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'planned'
                CHECK (status IN ('planned','needs_category','evaluated','recommended','in_progress','done','cancelled')),
  -- Phase 6: request created for this task once the customer approves the project
  child_povprasevanje_id uuid REFERENCES public.povprasevanja(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (intent_id, position),
  UNIQUE (id, intent_id)
);
CREATE INDEX idx_intent_tasks_category ON public.intent_tasks (category_id);
CREATE INDEX idx_intent_tasks_child ON public.intent_tasks (child_povprasevanje_id)
  WHERE child_povprasevanje_id IS NOT NULL;

-- ---------- Phase 1: run records. EXTENDS agent_jobs (0 rows today) ----------
ALTER TABLE public.agent_jobs ALTER COLUMN user_id DROP NOT NULL;   -- anonymous requests
ALTER TABLE public.agent_jobs
  ADD COLUMN IF NOT EXISTS povprasevanje_id uuid REFERENCES public.povprasevanja(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS intent_id        uuid REFERENCES public.service_intents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS intent_task_id   uuid REFERENCES public.intent_tasks(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS parent_job_id    uuid REFERENCES public.agent_jobs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS correlation_id   uuid,
  ADD COLUMN IF NOT EXISTS idempotency_key  text,
  ADD COLUMN IF NOT EXISTS worker_version   text,
  ADD COLUMN IF NOT EXISTS attempt          integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS error_code       text,
  ADD COLUMN IF NOT EXISTS deadline_at      timestamptz;
CREATE UNIQUE INDEX uq_agent_jobs_idempotency
  ON public.agent_jobs (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_agent_jobs_intent ON public.agent_jobs (intent_id, queued_at);
CREATE INDEX idx_agent_jobs_povprasevanje ON public.agent_jobs (povprasevanje_id, queued_at);

-- Users may insert their own jobs today. They must not be able to forge engine runs.
DROP POLICY IF EXISTS "Users insert own agent jobs" ON public.agent_jobs;
CREATE POLICY "Users insert own agent jobs" ON public.agent_jobs
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND job_type NOT LIKE 'intel\_%'
    AND povprasevanje_id IS NULL AND intent_id IS NULL
    AND intent_task_id IS NULL AND parent_job_id IS NULL
    AND idempotency_key IS NULL
  );

-- ---------- Phase 1: usage telemetry columns that emitAITelemetry() already sends ----------
ALTER TABLE public.ai_usage_logs
  ADD COLUMN IF NOT EXISTS request_id text,
  ADD COLUMN IF NOT EXISTS provider   text,
  ADD COLUMN IF NOT EXISTS endpoint   text,
  ADD COLUMN IF NOT EXISTS error      text;

-- ---------- Phase 1: atomic per-request budget ----------
CREATE OR REPLACE FUNCTION public.reserve_intent_budget(p_intent_id uuid, p_max_cost_usd numeric)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH upd AS (
    UPDATE service_intents
       SET llm_calls_used    = llm_calls_used + 1,
           cost_reserved_usd = cost_reserved_usd + p_max_cost_usd,
           updated_at        = now()
     WHERE id = p_intent_id
       AND p_max_cost_usd >= 0
       AND llm_calls_used < llm_calls_limit
       AND cost_reserved_usd + p_max_cost_usd <= cost_limit_usd
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM upd);
$$;
REVOKE ALL ON FUNCTION public.reserve_intent_budget(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_intent_budget(uuid, numeric) TO service_role;

-- ---------- Phase 2: exploration events (append-only) ----------
CREATE TABLE public.exploration_events (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  povprasevanje_id  uuid NOT NULL,      -- no FK on purpose: the trail must outlive the request
  intent_id         uuid,
  intent_task_id    uuid,
  job_id            uuid,
  correlation_id    uuid NOT NULL,
  event_type        text NOT NULL CHECK (event_type IN (
                      'intent_extracted','intent_superseded','task_planned','search_executed',
                      'candidate_evaluated','recommendation_created','approval_requested',
                      'approval_decided','action_executed','action_failed','outcome_recorded')),
  subject_type      text CHECK (subject_type IN
                      ('povprasevanje','obrtnik','category','ponudba','lead_assignment','approval')),
  subject_id        uuid,
  actor_type        text NOT NULL CHECK (actor_type IN ('system','customer','provider','admin')),
  actor_id          uuid,
  dedupe_key        text NOT NULL UNIQUE,
  payload           jsonb NOT NULL DEFAULT '{}'::jsonb,   -- IDs and codes only, no personal data
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((subject_type IS NULL) = (subject_id IS NULL))
);
CREATE INDEX idx_exploration_events_request ON public.exploration_events (povprasevanje_id, id);
CREATE INDEX idx_exploration_events_subject ON public.exploration_events (subject_type, subject_id, id)
  WHERE subject_id IS NOT NULL;

-- ---------- Phase 2: Resource Graph as a view, not a table ----------
CREATE VIEW public.resource_graph_edges
WITH (security_invoker = true) AS
  SELECT 'obrtnik'::text AS from_type, oc.obrtnik_id AS from_id, 'offers_category'::text AS edge,
         'category'::text AS to_type, oc.category_id AS to_id, '{}'::jsonb AS attributes
    FROM public.obrtnik_categories oc
  UNION
  SELECT 'obrtnik', op.id, 'offers_category', 'category', op.category_id, '{}'::jsonb
    FROM public.obrtnik_profiles op WHERE op.category_id IS NOT NULL
  UNION ALL
  SELECT 'obrtnik', sa.obrtnik_id, 'serves_area', 'service_area', sa.id,
         jsonb_build_object('city', sa.city, 'region', sa.region, 'radius_km', sa.radius_km)
    FROM public.service_areas sa WHERE sa.is_active
  UNION ALL
  SELECT 'obrtnik', po.obrtnik_id, 'worked_on', 'povprasevanje', po.povprasevanje_id,
         jsonb_build_object('ponudba_id', po.id, 'status', po.status)
    FROM public.ponudbe po WHERE po.status = 'sprejeta';
REVOKE ALL ON public.resource_graph_edges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.resource_graph_edges TO service_role;

-- ---------- Phase 4: scores and evidence (immutable) ----------
CREATE TABLE public.recommendation_scores (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id             uuid NOT NULL REFERENCES public.agent_jobs(id) ON DELETE RESTRICT,
  povprasevanje_id   uuid NOT NULL,
  intent_task_id     uuid,
  obrtnik_id         uuid NOT NULL,      -- no FK: survives provider deletion
  decision           text NOT NULL CHECK (decision IN ('recommended','eligible','excluded')),
  rank               integer CHECK (rank > 0),
  quality_score      numeric(6,2),       -- before any commercial factor
  tier_multiplier    numeric(4,2) NOT NULL DEFAULT 1.00,
  final_score        numeric(6,2),
  components         jsonb NOT NULL DEFAULT '[]'::jsonb,   -- ScoringReason[]
  exclusion_codes    text[] NOT NULL DEFAULT '{}',
  algorithm_version  text NOT NULL,
  weights_hash       text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (job_id, intent_task_id, obrtnik_id),
  CHECK (decision <> 'excluded'    OR cardinality(exclusion_codes) > 0),
  CHECK (decision <> 'recommended' OR (rank IS NOT NULL AND final_score IS NOT NULL))
);
CREATE INDEX idx_rec_scores_request  ON public.recommendation_scores (povprasevanje_id, created_at DESC);
CREATE INDEX idx_rec_scores_provider ON public.recommendation_scores (obrtnik_id, created_at DESC);

CREATE TABLE public.recommendation_evidence (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  score_id       uuid NOT NULL REFERENCES public.recommendation_scores(id) ON DELETE RESTRICT,
  fact_key       text NOT NULL,          -- e.g. 'rating.average'
  fact_value     jsonb NOT NULL,         -- {"value": null} when unknown
  trust          text NOT NULL CHECK (trust IN
                   ('platform_verified','external_verified','platform_measured',
                    'provider_declared','ai_interpretation','unknown')),
  source_table   text,
  source_id      text,
  source_column  text,
  observed_at    timestamptz NOT NULL,   -- when the engine read it
  verified_at    timestamptz,            -- when someone last verified it
  CHECK (trust NOT IN ('platform_verified','external_verified') OR verified_at IS NOT NULL),
  CHECK (trust IN ('ai_interpretation','unknown') OR source_table IS NOT NULL),
  UNIQUE (score_id, fact_key)
);

-- ---------- Append-only guard (Phases 2 and 4) ----------
CREATE OR REPLACE FUNCTION public.reject_evidence_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_setting('liftgo.retention_job', true) = 'on' AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only table: % not allowed on %', TG_OP, TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER trg_exploration_events_immutable
  BEFORE UPDATE OR DELETE ON public.exploration_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_evidence_mutation();
CREATE TRIGGER trg_rec_scores_immutable
  BEFORE UPDATE OR DELETE ON public.recommendation_scores
  FOR EACH ROW EXECUTE FUNCTION public.reject_evidence_mutation();
CREATE TRIGGER trg_rec_evidence_immutable
  BEFORE UPDATE OR DELETE ON public.recommendation_evidence
  FOR EACH ROW EXECUTE FUNCTION public.reject_evidence_mutation();

-- ---------- Phase 5: approvals. EXTENDS hitl_approvals (0 rows today) ----------
ALTER TABLE public.hitl_approvals
  ADD COLUMN IF NOT EXISTS povprasevanje_id  uuid REFERENCES public.povprasevanja(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS job_id            uuid REFERENCES public.agent_jobs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS action_type       text,
  ADD COLUMN IF NOT EXISTS approval_level    smallint CHECK (approval_level = 2),  -- level 3 is not representable (ADR-08)
  ADD COLUMN IF NOT EXISTS payload_hash      text,
  ADD COLUMN IF NOT EXISTS expires_at        timestamptz,
  ADD COLUMN IF NOT EXISTS decided_at        timestamptz,
  ADD COLUMN IF NOT EXISTS consumed_at       timestamptz;
CREATE INDEX idx_hitl_pending_approver
  ON public.hitl_approvals (approver_id, created_at) WHERE status = 'pending';

DROP POLICY IF EXISTS "approver_can_view"   ON public.hitl_approvals;
DROP POLICY IF EXISTS "approver_can_decide" ON public.hitl_approvals;
DROP POLICY IF EXISTS "admin_full_select"   ON public.hitl_approvals;
DROP POLICY IF EXISTS "admin_full_update"   ON public.hitl_approvals;
CREATE POLICY "approver_can_view" ON public.hitl_approvals
  FOR SELECT TO authenticated USING (approver_id = (SELECT auth.uid()));
CREATE POLICY "admin_can_view" ON public.hitl_approvals
  FOR SELECT TO authenticated USING (public.is_admin());
-- no UPDATE policy: decisions go through the function below

CREATE OR REPLACE FUNCTION public.decide_approval(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r hitl_approvals%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM hitl_approvals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND
     -- only level 2 can be decided; level 3 is refused for everyone, admins included (ADR-08)
     OR r.approval_level IS DISTINCT FROM 2
     OR r.approver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'already decided'; END IF;
  IF r.expires_at IS NULL OR r.expires_at <= now() THEN RAISE EXCEPTION 'expired'; END IF;
  UPDATE hitl_approvals
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         approver_id = auth.uid(), approver_note = p_note,
         decided_at = now(), updated_at = now()
   WHERE id = p_id;
  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_approval(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_approval(uuid, boolean, text) TO authenticated;

-- one approval executes one exact payload, once
CREATE OR REPLACE FUNCTION public.consume_approval(p_id uuid, p_action text, p_payload_hash text)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH upd AS (
    UPDATE hitl_approvals SET consumed_at = now()
     WHERE id = p_id AND approval_level = 2 AND status = 'approved' AND consumed_at IS NULL
       AND expires_at > now() AND action_type = p_action AND payload_hash = p_payload_hash
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM upd);
$$;
REVOKE ALL ON FUNCTION public.consume_approval(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_approval(uuid, text, text) TO service_role;

-- ---------- Phase 6: dependencies ----------
CREATE TABLE public.intent_task_dependencies (
  intent_id          uuid NOT NULL,
  task_id            uuid NOT NULL,
  depends_on_task_id uuid NOT NULL,
  kind               text NOT NULL DEFAULT 'finish_to_start'
                     CHECK (kind IN ('finish_to_start','coordinate')),
  PRIMARY KEY (task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id),
  -- composite FKs keep both ends inside one intent
  FOREIGN KEY (task_id, intent_id)            REFERENCES public.intent_tasks (id, intent_id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on_task_id, intent_id) REFERENCES public.intent_tasks (id, intent_id) ON DELETE CASCADE
);
CREATE INDEX idx_itd_depends_on ON public.intent_task_dependencies (depends_on_task_id);

-- ---------- RLS for new tables ----------
ALTER TABLE public.service_intents          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intent_tasks             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exploration_events       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recommendation_scores    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recommendation_evidence  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intent_task_dependencies ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.service_intents, public.intent_tasks, public.exploration_events,
  public.recommendation_scores, public.recommendation_evidence, public.intent_task_dependencies
  FROM anon, authenticated;
-- customers read their own plan; budget columns stay server-side
GRANT SELECT (id, povprasevanje_id, version, status, intent, missing_fields, created_at)
  ON public.service_intents TO authenticated;
GRANT SELECT ON public.intent_tasks, public.intent_task_dependencies TO authenticated;
-- events, scores and evidence: read by admins through server routes only (service role)

CREATE POLICY "customer_reads_own_intent" ON public.service_intents
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.povprasevanja p
     WHERE p.id = service_intents.povprasevanje_id AND p.narocnik_id = (SELECT auth.uid())));
CREATE POLICY "customer_reads_own_intent_tasks" ON public.intent_tasks
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.service_intents s WHERE s.id = intent_tasks.intent_id));
CREATE POLICY "customer_reads_own_dependencies" ON public.intent_task_dependencies
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.service_intents s WHERE s.id = intent_task_dependencies.intent_id));
```

## Appendix B · Checks run on the temporary instance

| Check | Result |
|---|---|
| Whole script applies to stand-in tables | Pass |
| Second live intent for the same request | Rejected |
| Third LLM call with a limit of two | Refused |
| Update of an event | Rejected |
| Another user reads an intent or approval | 0 rows |
| Another user approves | `forbidden` |
| User inserts a forged engine run | Rejected by RLS |
| User reads budget columns | Permission denied |
| Correct approver approves | Accepted |
| Row with level 3 is inserted | Rejected by the constraint |
| Constraint removed: named approver who is an admin decides level 3 | `forbidden` |
| Constraint removed: approved level 3 row is consumed | Refused |
| Approval used with a different payload, then correctly, then again | Refused, accepted, refused |

These checks cover the logic of the proposal only. They do not replace tests against a copy of the live schema.
