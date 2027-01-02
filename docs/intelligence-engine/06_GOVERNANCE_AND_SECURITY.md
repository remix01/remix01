# 06 · Governance and Security

Status: proposal. Section 9 lists existing problems that must be fixed first.

## 1. Approval levels

| Level | Actions | Who decides | Enforcement |
|---|---|---|---|
| **1 · Automated** | Extract intent, categorise, search, evaluate, prepare recommendations | System | Budget, schema and kill switch |
| **2 · User approval** | Send a request to selected providers, publish an offer, confirm an appointment, accept a ponudba | The customer or provider concerned | `decide_approval()` by the named person |
| **3 · Restricted** | Payment, refund, escrow release, dispute decision, contract or price change | Existing flow with an authorised person | **Not available to the engine at all** |

### Level 3 in practice
The engine has no function, job type or tool for level 3. This is stronger than an approval step. The intelligence module must not import `lib/stripe*`, `lib/escrow`, `lib/mcp/payments` or `lib/services/taskOrchestrator`, nor enqueue any job of the types `stripe*`, `*_escrow` or `*_payment`. A lint rule and a test check this.

### Existing automatic distribution
Today, submitting a request already notifies suitable providers by email and push. This stays unchanged. Level 2 applies to **additional** sending that the engine proposes. Whether the submission itself should count as consent for targeted sending is a product decision; see open questions.

### Anonymous customers
20 of 21 requests have no user account, so there is nobody who can approve at level 2. For these requests the engine stops after preparing the recommendation, and an administrator may continue manually. An approval link by email would need its own security design and is not part of this proposal.

## 2. Policy table

Policies are typed code in `governance/policy.ts`, reviewed like other code.

```ts
export const ACTION_POLICY = {
  extract_intent:        { level: 1 },
  search_providers:      { level: 1 },
  prepare_recommendation:{ level: 1 },
  dispatch_to_providers: { level: 2, approver: 'customer', ttlHours: 72 },
  publish_offer:         { level: 2, approver: 'provider', ttlHours: 72 },
  confirm_appointment:   { level: 2, approver: 'customer', ttlHours: 48 },
  accept_offer:          { level: 2, approver: 'customer', ttlHours: 72 },
} as const satisfies Record<EngineAction, ActionPolicy>
```

An unknown action is refused. Level 3 actions are absent, so they are refused too.

## 3. Approval process

1. The server creates the approval with action, named approver, expiry and a hash of the exact payload.
2. The person sees the content and decides. `decide_approval()` checks identity, status and expiry in the database.
3. `consume_approval()` marks it as used, but only for the same action and payload.
4. The **existing** service performs the action with its own checks. For an offer this is `accept_ponudba`, called with the customer's session.

If step 4 fails after step 3, the approval stays used and a new one is needed. This is safer than executing twice.

An LLM can neither create, decide nor consume an approval. `waitForApproval()`, which polls for up to five minutes, is not used; the decision starts a new job.

## 4. Limits

| Limit | Starting value | Enforced by |
|---|---|---|
| LLM calls per request | 4 | `reserve_intent_budget()` |
| Cost per request | 0.05 USD | `reserve_intent_budget()` |
| Tokens per call | 6,000 in, 1,500 out | LLM client |
| Engine cost per day | 5 USD | Sum over `agent_jobs`, checked before each call |
| Planner run time | 45 s (platform limit 60 s) | `AbortSignal` |
| Retries | 2 per worker, 3 per QStash job | Runner, queue |
| Requests per signed-in user | Existing AI rate limit | `checkAIRateLimit()` |
| Planning runs per request | 3 intent versions per day | Planner |
| Tasks per request | 6 | Zod schema |

The recorded average is about 0.003 USD per AI call (0.44 USD for 151 calls), so 0.05 USD is generous. All values are configuration and should be adjusted after four weeks of shadow operation.

The budget is **reserved before** the call with the maximum possible cost and is not returned afterwards. Failed calls therefore count, which today's logging misses. The daily limit is checked by reading a sum, so parallel calls can exceed it slightly; the per-request limit is atomic.

## 5. Kill switches

Use `agent_flags`: `intel.enabled`, `intel.shadow_only`, `intel.worker.<name>` and `intel.dispatch`.

Two details in `lib/features/agentFlags.ts` matter:
- `isFeatureEnabled()` returns **`true`** by default for unknown flags. Engine code must pass `false` explicitly.
- Results are cached for 60 seconds per server instance, so a switch takes up to one minute.

A category allowlist (`intel_category_allowlist` in configuration) limits the engine to selected trades. Trades with legal requirements, such as gas and electrical work, stay excluded until Verification can prove the qualification.

## 6. Permissions and data access

- Workers declare the tables they read (document 03) and receive only a repository for these.
- No worker gets a customer's name, email address or phone number.
- The LLM receives title, description, category list and city. Before the call, code removes email addresses, phone numbers and IBANs with patterns. Patterns do not catch everything, for example a street name in free text.
- LLM tool calls: **none** in the first phases. The planner uses one structured output. If tools are added later, each argument is validated by zod, IDs are checked against the current request, and ownership is checked on the server.

## 7. Prompt injection

Customer descriptions, provider descriptions and offer messages are untrusted text.

| Defence | Effect |
|---|---|
| The LLM has no tools and no write access | A successful injection can only produce a wrong intent |
| Strict schema, enums and length limits | Unexpected output is rejected |
| Category must exist in the database | No invented categories |
| Quotes must occur in the source | Invented scope is dropped |
| Provider text never enters the matching decision | Providers cannot talk themselves into a higher rank |
| Text is passed as marked data in the user message | Lowers the risk, does not remove it |

The current `injectionGuard` is not used for free text: it rejects normal sentences with brackets or `&`. It logs suspicious patterns at most.

## 8. Validation and audit

- **Input:** zod at the job boundary. Job payloads contain only IDs; the worker reads current data from the database.
- **Output:** zod, then business rules.
- **State changes:** only through `lib/state/*` and database functions with row locks.
- **Audit:** every run, approval and refusal is stored. Refusals for budget or permission reasons also create an alert through the existing `lib/observability/alerting.ts`.

## 9. Existing problems that block the engine

These were documented, not fixed. IDs refer to document 01.

| Must be fixed before | Finding | Action |
|---|---|---|
| Phase 1 | F-06 | Remove code execution and file editing from `support_agent` and `default` |
| Phase 1 | `get_task_details` and RAG without ownership check | Limit to the calling user |
| Phase 1 | F-10 | Let the LLM only suggest; an administrator activates a provider |
| Phase 3 | F-01 | Correct the matching query |
| Phase 3 | F-11 | Replace the LLM matching behind `/api/agent/match` by the Matching Worker, keep the response format |
| Phase 4 | F-08 | Provide a public view with selected columns, move callers, then remove the open policy |
| Phase 5 | F-05 | Replace the approval policies |
| Phase 5 | F-09 | Restrict direct updates of `ponudbe`; accept only through `accept_ponudba` |
| Immediately, independent of the engine | F-02, F-03, F-04, F-12, F-07 | Payment and data-protection risks |

F-08 and F-09 change existing RLS policies and need a separate, explicitly approved task with tests of all callers.

## 10. Guarantees that must remain

1. The engine never bypasses Stripe, escrow, authentication or RLS controls.
2. The existing request flow works when the engine is off.
3. The service role is used only in server code.
4. Secrets never appear in prompts, logs, evidence or documentation.

## 11. Open questions for the owner

1. Does submitting a request count as consent for the engine to contact selected providers?
2. Should anonymous customers be encouraged to create an account, or receive an approval link?
3. Which trades need proof of qualification?
4. Must customers be told that a paid plan affects ranking? (legal advice)
