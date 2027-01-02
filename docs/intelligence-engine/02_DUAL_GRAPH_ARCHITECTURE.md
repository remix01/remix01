# 02 · Dual Graph Architecture

Status: proposal. Nothing described as "new" exists today.

## 1. Decision

Keep both graphs in the existing PostgreSQL database. The Resource Graph is a **view** over existing tables. The Exploration Graph is **a few new tables plus an append-only event table**. No graph database is introduced.

## 2. Two graphs, two purposes

| | Resource Graph | Exploration Graph |
|---|---|---|
| Question | What exists in the marketplace? | What did we consider, decide and do? |
| Lifetime | Current state, changes in place | History, never changes |
| Writers | Existing app flows only | Intelligence engine only |
| Truth | Facts | A record of a process |

The engine **reads** the Resource Graph and **writes** the Exploration Graph. It never writes a conclusion back as a fact. A recommendation cannot raise a provider's rating, for example.

```mermaid
graph LR
  subgraph Resource Graph - existing tables
    O[obrtnik_profiles]
    C[categories]
    A[service_areas]
    V[obrtnik_availability]
    R[ocene]
    P[povprasevanja]
    N[ponudbe]
  end
  subgraph Exploration Graph - new
    I[service_intents]
    T[intent_tasks]
    J[agent_jobs - extended]
    S[recommendation_scores]
    E[recommendation_evidence]
    X[exploration_events]
  end
  O --- C
  O --- A
  O --- V
  O --- R
  N --- O
  N --- P
  I -->|anchor| P
  T --> I
  T -->|anchor| C
  J --> I
  S --> J
  S -->|anchor| O
  E --> S
  E -.->|source reference| O
  X -.-> I
```

## 3. Resource Graph

### Nodes
| Node | Existing source | State of the data |
|---|---|---|
| Provider | `obrtnik_profiles` | 18 rows |
| Company | `obrtnik_profiles.business_name`, `ajpes_id` | One provider is one company today; no separate table needed |
| Service / category | `categories` | 23 rows |
| Location | City text; coordinates only in `service_areas` and `povprasevanja` | No coordinates stored |
| Service area | `service_areas` | Empty |
| Pricing | `obrtnik_profiles.hourly_rate`, `ponudbe.price_estimate` | 1 rate, 1 offer |
| Availability | `obrtnik_availability`, `is_available`, `vacation_mode` | Weekly schedule empty |
| Certification | `certificate_urls` | Empty, and not verified by anyone |
| Reference | `portfolio_items` | Empty |
| Rating | `ocene`, `avg_rating` | None |

### Edges
All first-phase edges come from foreign keys that already exist, so storing them again would create a second truth. They are exposed through the view `resource_graph_edges` (SQL in document 04).

| Edge | From → to | Source |
|---|---|---|
| `offers_category` | provider → category | `obrtnik_categories` and `obrtnik_profiles.category_id` |
| `serves_area` | provider → area | `service_areas` |
| `worked_on` | provider → request | accepted `ponudbe` |

A stored `resource_relationships` table is justified only when an edge has no foreign key and has attributes of its own, such as "these two companies regularly work together". Nothing produces such data today.

## 4. Exploration Graph

| Concept in the brief | Representation |
|---|---|
| Customer request | `povprasevanja` (existing) |
| Structured intent | `service_intents` |
| Task decomposition | `intent_tasks` |
| Search operation | `exploration_events` type `search_executed`, plus the worker's `agent_jobs` row |
| Candidate provider, matching result | `recommendation_scores`, one row per provider considered, including excluded ones |
| Evaluation criterion | `recommendation_scores.components` and `recommendation_evidence` |
| Recommendation decision | `recommendation_scores.decision` and event `recommendation_created` |
| Approval | `hitl_approvals` (extended) and approval events |
| Execution | events `action_executed` and `action_failed` |
| Outcome | event `outcome_recorded`, linked to `ponudbe` and `ocene` |

## 5. Anchors

An anchor is a stable ID that appears in both graphs.

| Anchor | Type | Rule |
|---|---|---|
| Request | `povprasevanja.id` | Root of every exploration. Required. |
| Provider | `obrtnik_profiles.id` | Equals `profiles.id` and `auth.users.id`. Never use the legacy `partners.id`. |
| Category | `categories.id` | Never category text |
| Offer | `ponudbe.id` | Connects a recommendation to its outcome |

`tasks.id` and `service_requests.id` are **not** anchors, because those tables are not part of the live flow.

Workflow tables use foreign keys to the anchors. Evidence and event tables store the ID **without** a foreign key, because the trail must survive the deletion of a request or provider. A daily check counts IDs that no longer resolve.

## 6. Example queries

"Why was this provider not recommended?"

```sql
SELECT s.decision, s.exclusion_codes, s.components, s.algorithm_version, s.created_at
FROM recommendation_scores s
WHERE s.povprasevanje_id = $1 AND s.obrtnik_id = $2
ORDER BY s.created_at DESC;
```

"Did customers choose our first recommendation?"

```sql
SELECT count(*) FILTER (WHERE p.obrtnik_id = s.obrtnik_id) AS chose_first, count(*) AS total
FROM recommendation_scores s
JOIN ponudbe p ON p.povprasevanje_id = s.povprasevanje_id AND p.status = 'sprejeta'
WHERE s.rank = 1;
```

Both are ordinary indexed queries. Every question in the brief needs three joins or fewer.

## 7. When a graph database would become necessary

Reconsider only when **at least two** of these hold and have been measured:

1. A product feature needs paths of four or more variable-length steps, such as subcontractor networks.
2. Recursive PostgreSQL queries exceed 200 ms at p95 with correct indexes.
3. There are more than about 10 million edges with real traversal traffic.
4. Graph algorithms such as community detection must run online, not in a nightly job.

These thresholds are engineering judgement, not measurements. With 18 providers and 21 requests, none is close. A second database today would add synchronisation, a separate permission model without Supabase RLS, and running costs.

Between the current step and a graph database there are cheaper steps: a materialised view, a stored edge table, then recursive queries.

## 8. Data needed first

The graph is only as useful as its facts. In order of value:
1. Category for every request (20 of 21 have none).
2. Coordinates for every request and provider.
3. Categories for every provider.
4. Availability and rates entered by providers.
5. Evidence for the verified status.

Items 1 to 3 belong to Phase 0 and Phase 1. Items 4 and 5 need the providers and an administrator; no AI can supply them.
