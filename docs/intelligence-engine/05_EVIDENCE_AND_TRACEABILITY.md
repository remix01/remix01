# 05 · Evidence and Traceability

Status: proposal.

## 1. Goal

For every recommendation, an administrator can answer months later:
1. Which providers were considered?
2. Why was this one recommended, and why were the others not?
3. Which data was used, where did it come from and how old was it?
4. Which version of the rules produced the result?
5. Who approved it and what happened next?

Today this is not possible. `matching_logs` stores only the top five, and excluded providers are not recorded.

## 2. What is recorded

| Requirement | Stored in |
|---|---|
| Request ID | `povprasevanje_id` in all engine tables |
| Intent ID | `agent_jobs.intent_id`, `exploration_events.intent_id` |
| Provider ID | `recommendation_scores.obrtnik_id` |
| Matching criteria | `recommendation_scores.components` |
| Source data | `recommendation_evidence.fact_value` with source table, ID and column |
| Verification time | `recommendation_evidence.verified_at` |
| Scoring result | `quality_score`, `tier_multiplier`, `final_score`, `rank` |
| Reasons for recommendation | `components`, each with code, message and points |
| Reasons for exclusion | `exclusion_codes` |
| Algorithm version | `algorithm_version` and `weights_hash` |
| Model version | `service_intents.model_used`, `prompt_version`, `agent_jobs.model_used` |
| Execution history | `agent_jobs`, `exploration_events` |

## 3. Trust levels

Each fact has exactly one level. This is the boundary between verified facts and AI interpretation.

| Level | Meaning | Example |
|---|---|---|
| `platform_verified` | An administrator confirmed it, with a date | Approved verification |
| `external_verified` | An external register confirmed it, with a date | AJPES entry |
| `platform_measured` | Calculated from recorded events | Rating average from `ocene` |
| `provider_declared` | The provider entered it | `hourly_rate`, `certificate_urls`, `response_time_hours` |
| `ai_interpretation` | An LLM derived it | Category suggestion |
| `unknown` | No data | Missing coordinates |

### Current facts and their correct level
| Fact | Level today | Comment |
|---|---|---|
| `is_verified` | `provider_declared` at most | No verification record exists for the 18 flags. An administrator must confirm them before they count as verified |
| `avg_rating` with 0 reviews | `unknown` | 0 means "no reviews", not "bad" |
| `response_time_hours` | `provider_declared` | Editable by the provider. Replace by a measured value from `lead_assignments.responded_at` |
| `certificate_urls` | `provider_declared` | A file is not a checked certificate |
| Distance from the city centre | `platform_measured` | Precision `city` must be recorded |

### Rules
1. `ai_interpretation` never enters a score. It may influence category and task splitting, which the customer can correct.
2. `unknown` gives zero points and the reason "no data". It is never replaced by a default. The current scorer uses 999 km and 240 minutes as substitutes; these must not appear as facts.
3. Provider-declared facts are shown as "according to the provider".

## 4. No invented facts

Ratings, prices, availability, certificates and qualifications can reach a user only through this path:

`database → evidence row → score → template → screen`

There is no path from LLM text to a fact field. In addition:

- Worker outputs contain provider IDs, which code checks against the candidate list.
- The customer interface reads numbers from `recommendation_scores`, never from explanation text.
- If an LLM rewrites an explanation, code compares all numbers, prices, dates and names with the input. If one is new, the template text is used.
- The number check cannot detect every misleading sentence, such as "very reliable". Therefore the first version uses **templates only**.

Example (Slovenian customer text from a template):

> Priporočeno, ker izvajalec opravlja storitev *Vodovod*, je oddaljen približno 12 km (razdalja med kraji) in ima 4,8 od 5 na podlagi 6 ocen.

If there are no reviews, the sentence says "Izvajalec še nima ocen".

## 5. Paid tier

The current scorer multiplies the score by up to 1.5 for paid plans. This is a business decision and stays unchanged, but:

- `quality_score` and `tier_multiplier` are stored separately.
- The administrator view shows the order with and without the multiplier.
- Whether and how to tell customers that a paid plan affects ranking is a legal question. EU rules on ranking transparency, such as the Platform-to-Business Regulation and the Omnibus Directive, may apply. **Obtain legal advice before recommendations are shown to customers.**

## 6. Exclusion codes

| Code | Meaning |
|---|---|
| `category_mismatch` | Does not offer this category |
| `not_verified` | Not verified |
| `not_available`, `vacation`, `busy` | Status set by the provider |
| `outside_radius` | Further away than the service radius |
| `location_unknown` | Cannot be calculated |
| `lead_cap_reached`, `daily_limit_reached` | Capacity reached |
| `below_min_rating` | Has reviews and is below the limit |
| `account_blocked` | Blocked by an administrator |

`category_mismatch` is recorded as a count in the `search_executed` event, not as one row per provider. All other exclusions get a row.

## 7. Reproducing a result

A **replay** calculates the score again from stored evidence, not from current data:

1. Load the scores and evidence for the run.
2. Load the scorer for `algorithm_version` and compare `weights_hash`.
3. Calculate and compare score and rank.

Requirements for the scorer:
- A pure function: evidence in, result out. No database access, clock or random value inside.
- "Now" is an input, because activity points depend on time.
- Ties end with `obrtnik_id`. The current sort treats scores within 2 points as equal, which can give an order that depends on input order. It must be replaced by a fixed rule and a new algorithm version.
- Old scorer versions stay in the repository while their evidence is retained.

LLM extraction cannot be reproduced exactly. For this reason its **validated output** is stored, and replay starts from there.

## 8. Order of writing

Scores, evidence and the event `recommendation_created` are written in one database transaction, before anything is shown or sent. **No evidence, no recommendation.** This differs from today's logging, where a failed insert is ignored.

The transaction needs a database function, because the Supabase client cannot group several inserts. It belongs to Phase 4.

## 9. Disputes

An administrator route returns one timeline for a request: intent, candidates, reasons, approvals, dispatch, offers, acceptance and outcome. It is read-only and access is logged.

The evidence shows how LiftGO reached a recommendation. It does not prove the quality of the work, and it must not trigger a refund or escrow decision by itself (document 06, level 3).

A provider who asks "why was I not recommended?" can receive their own codes and points, but not the data of competitors.

## 10. Retention

| Data | Proposed period |
|---|---|
| Scores, evidence, events, runs | 24 months |
| Intent with customer text | As long as the request |
| `ai_usage_logs` | 90 days (unchanged) |

The 24 months are a starting proposal, not a legal minimum or maximum.
