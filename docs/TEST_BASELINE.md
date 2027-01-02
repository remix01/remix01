# Izhodišče padlih testov

**Popravek 2027-01-02:** `roleEscalation`, `attackVectors` in `raceConditions` v `__tests__/security` se spet zaženejo in so uspešni. Prej so klicali metode in tabele, ki ne obstajajo (`MessageBus.send`, `escrows`, `sessions`), in bi na pravi bazi brisali vrstice. Zdaj preverjajo resnične poti na sintetičnih podatkih. Ostaja 7 datotek, ki se ne zaženejo, in 63 padlih testov. Ti niso dokaz varnosti.

Izmerjeno 2026-12-28 z `npx jest --json` na `main` (`99350fb`) in na veji AI Concierge. Seznama padlih datotek in testov sta **enaka po imenih**.

| | Datoteke | Padle | Testi | Uspešni | Padli |
|---|---|---|---|---|---|
| `main` `99350fb` | 139 | 26 | 1262 | 1199 | 63 |
| AI Concierge | 140 | 26 | 1281 | 1218 | 63 |

## Datoteke, ki se ne zaženejo

Teh 10 datotek ne izvede nobenega testa, zato regresije v njih primerjava ne bi zaznala.

Manjka `.env.test`, zato `process.exit(1)`:

- `__tests__/escrow/escrow.test.ts`
- `__tests__/escrow/state.test.ts`
- `__tests__/escrow/stripe.integration.test.ts`
- `__tests__/escrow/unit.test.ts`
- `__tests__/escrow/webhookIdempotency.test.ts`

Jest ne prebere paketa `uuid` (`Unexpected token 'export'`):

- `__tests__/integration/escrowFlow.test.ts`
- `__tests__/performance/agentLatency.test.ts`

## Padli testi

- `__tests__/contract/agent-access-policy.contract.test.js`: 1
  - Tier matrix remains unchanged (free/basic/pro equivalent -> start/pro/elite) preserves configured limits and does not mutate billing/tiers in this change
- `__tests__/contract/agent-response-shapes.contract.test.js`: 2
  - Agent endpoint inventory contract (success/error/auth + plain JSON) all scoped endpoints keep legacy { error } branches and explicit 401 auth denied shape
  - Phase-1 dual-shape compatibility (offer-comparison/task-description/video-diagnosis) auth/tier/business logic constraints remain: auth checks kept, no new tier checks introduced
- `__tests__/contract/api-response-policy-guard.contract.test.js`: 1
  - API response policy guard (mutating endpoints) all non-allowlisted mutating routes use canonical helper or compatibility ok-shape
- `__tests__/contract/connect-account-lookup.contract.test.js`: 2
  - connect account lookup matrix 6) canonical partner lookup prefers obrtnik_profiles
  - connect account lookup matrix 7) legacy fallback lookup works via partners when canonical mapping is missing
- `__tests__/contract/offers-response-compat.contract.test.js`: 2
  - Ownership and non-owner denial contract createOffer enforces request ownership and denies non-owners
  - Ownership and non-owner denial contract createPonudba enforces obrtnik profile ownership and denies non-owners
- `__tests__/contract/povprasevanje-compatibility.contract.test.js`: 3
  - Povprasevanje payload compatibility contract accepts and maps modern request fields for authenticated create
  - Public create fallback insert compatibility contract keeps response shape for public create locked to { success, id }
  - Public create fallback insert compatibility contract tries modern insert first then falls back to legacy payload on schema mismatch
- `__tests__/contract/stripe-subscription-webhook-handlers.contract.test.js`: 1
  - Stripe subscription webhook handlers matrix 3) customer.subscription.updated -> syncs active tier with null userId path
- `__tests__/contract/subscription-service-mapping.contract.test.js`: 1
  - subscriptionService mapping + sync matrix 9) subscription status sync updates both profiles and obrtnik_profiles
- `__tests__/escrow/emailFlow.test.ts`: 1
  - email job routing and queue fail-fast throws in production when qstash is missing
- `__tests__/escrow/envQstashValidation.test.ts`: 1
  - QStash production env validation throws in production when required QStash env vars are missing
- `__tests__/escrow/jobProcessorRouting.test.ts`: 2
  - processJob active routing covers all actively enqueued job types without unknown-job fallthrough
  - processJob active routing fails fast for notify_dispute_resolved until worker exists
- `__tests__/marketplace/coreFlow.test.ts`: 7
  - Core Marketplace Flow Step 1 — Anonymous user submits povpraševanje POST /api/povprasevanje/public → 200 with an id
  - Core Marketplace Flow Step 1 — Anonymous user submits povpraševanje inserts into povprasevanja with correct schema (mock path)
  - Core Marketplace Flow Step 1 — Anonymous user submits povpraševanje rejects disposable email addresses
  - Core Marketplace Flow Step 1 — Anonymous user submits povpraševanje rejects honeypot-filled submissions (bot protection)
  - Core Marketplace Flow Step 1 — Anonymous user submits povpraševanje rejects missing required fields
  - Core Marketplace Flow Step 4 — Obrtnik submits ponudba rejects ponudba where obrtnik_id does not match authenticated user (403)
  - Core Marketplace Flow Step 5 — Naročnik receives notification returns { success: true } when insert succeeds
- `__tests__/performance/dbQueryPerformance.test.ts`: 2
  - DB Query Performance agent_logs query by user_id uses index
  - DB Query Performance ownership check query uses primary key lookup
- `__tests__/unit/state-machine/onboarding-state-machine.test.ts`: 2
  - transitionOnboardingState handles backfilled user with legacy "blocked" state transitioning to active
  - transitionOnboardingState handles backfilled user with legacy "completed" state
- `app/api/admin/leads/__tests__/leads.test.ts`: 11
  - Lead Management API GET /api/admin/leads - List Leads should list leads with status filter
  - Lead Management API GET /api/admin/leads - List Leads should reject unauthorized requests
  - Lead Management API GET /api/admin/leads - List Leads should support pagination
  - Lead Management API POST /api/admin/leads - Create Lead should create a new lead manually
  - Lead Management API POST /api/admin/leads - Create Lead should reject missing required fields
  - Lead Management API POST /api/admin/leads - Create Lead should reject unauthorized requests
  - Lead Management API POST /api/admin/leads/approve - Bulk Approve should approve leads in bulk
  - Lead Management API POST /api/admin/leads/approve - Bulk Approve should reject invalid status
  - Lead Management API POST /api/admin/leads/approve - Bulk Approve should require ids array
  - Lead Management API POST /api/admin/leads/auto-process - AI Evaluation should process leads with AI evaluation
  - Lead Management API POST /api/admin/leads/auto-process - AI Evaluation should return empty if no leads to process
- `lib/agent/state-machine/state-machine.test.ts`: 24
  - Escrow State Machine should allow paid → disputed transition
  - Escrow State Machine should allow paid → refunded transition
  - Escrow State Machine should allow paid → released transition
  - Escrow State Machine should allow pending → cancelled transition
  - Escrow State Machine should allow pending → paid transition
  - Escrow State Machine should log rejected transitions to audit table
  - Escrow State Machine should log terminal state violations
  - Escrow State Machine should reject any transition FROM cancelled (terminal state)
  - Escrow State Machine should reject any transition FROM refunded (terminal state)
  - Escrow State Machine should reject any transition FROM released (terminal state)
  - Escrow State Machine should reject pending → disputed (invalid transition)
  - Escrow State Machine should reject pending → refunded (invalid transition)
  - Escrow State Machine should reject pending → released (invalid transition)
  - Escrow State Machine should return 404 for non-existent escrow
  - Escrow State Machine should throw for invalid target status
  - Inquiry State Machine should allow pending → closed transition
  - Inquiry State Machine should allow pending → offer_received transition
  - Inquiry State Machine should reject pending → accepted (invalid)
  - Inquiry State Machine should reject transitions from completed (terminal)
  - Offer State Machine should allow poslana → sprejeta transition
  - Offer State Machine should allow poslana → zavrnjena transition
  - Offer State Machine should reject sprejeta → zavrnjena (terminal)
  - State Machine Integration should reject unknown resource type
  - State Machine Integration should work with actual API flow
