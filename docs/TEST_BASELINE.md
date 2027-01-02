# Izhodišče testov

Strojno berljiv in edini veljaven seznam je [`__tests__/baseline/baseline.json`](../__tests__/baseline/baseline.json): vsak test po imenu in izid. Stanje ob zapisu: **1891 uspešnih, 63 padlih, 8 datotek, ki se ne zaženejo**. Padli in nezagnani testi niso dokaz varnosti.

## Primerjava

```bash
pnpm test:baseline            # zažene vse teste in primerja
pnpm test:baseline --update   # zapiše nove uspešne in popravljene teste
```

Primerjava pade ob novem padcu, datoteki, ki se ne zažene več, na novo preskočenem ali izginulem testu in napaki zunaj testov (npr. v `afterAll`). Ujemanje mora biti natančno, zato pade tudi, če nov ali popravljen test še ni zapisan: drugače bi lahko kasneje neopazno izginil. Izgube zapiše samo `--update --accept-losses`; razlog navedite v PR-ju.

GitHub Actions jo zažene pri vsakem PR-ju (`test-baseline.yml`). Obvezna ni, dokler tega ne določijo pravila veje `main`.

## Zaprto omrežje

Velja za vse tri nastavitve Jest (`__tests__/safety/`), pred prvo vrstico aplikacije:

- Vsaka povezava TCP, UDP, DNS in vtičnica Unix se ustavi pred prvim bajtom. To zajame tudi Stripe, Supabase, Resend in SMTP.
- Zaprt je tudi ta računalnik, ker lahko posrednik na `127.0.0.1` zahtevi sam doda prave poverilnice. `pnpm test:guard` to dokaže s posrednikom, ki jih dodaja: brez zapore poverilnica pride skozi, z njo ne pride nič.
- `TEST_ALLOW_LOCAL_PORTS=3000,5432` odpre posamezna lokalna vrata, nikoli pa vrat posrednika. Testi s strežnikom (`pnpm test:escrow`, `pnpm test:marketplace`) ga zdaj potrebujejo. Stikala za druge naslove ni.
- Testi se ne začnejo, če okolje vsebuje ključ Stripe LIVE ali naslov ali ključ produkcijskega Supabase. Ključi za pošiljanje in plačljive storitve se odstranijo.
- Test ne more zagnati `curl`, `psql`, drugega procesa Node ali niti; dovoljeni so samo programi, ki berejo repozitorij.

Zapora varuje pred pomoto, ne pred namerno zlonamerno testno kodo. `resend-mcp/` ima svoje teste (Vitest) in tu ni zajet.

## Datoteke, ki se ne zaženejo (8)

- `__tests__/escrow/escrow.test.ts`: manjka `.env.test`, zato `process.exit(1)`
- `__tests__/escrow/state.test.ts`: manjka `.env.test`, zato `process.exit(1)`
- `__tests__/escrow/stripe.integration.test.ts`: manjka `.env.test`, zato `process.exit(1)`
- `__tests__/escrow/unit.test.ts`: manjka `.env.test`, zato `process.exit(1)`
- `__tests__/escrow/webhookIdempotency.test.ts`: manjka `.env.test`, zato `process.exit(1)`
- `__tests__/integration/escrowFlow.test.ts`: Jest ne prebere paketa `uuid`
- `__tests__/performance/agentLatency.test.ts`: Jest ne prebere paketa `uuid`
- `__tests__/unit/image-metadata.test.ts`: `sharp` ni med odvisnostmi; deluje le tam, kjer je nameščen globalno

## Padli testi (63)

- `lib/agent/state-machine/state-machine.test.ts`: 24
  - Escrow State Machine › should allow paid → disputed transition
  - Escrow State Machine › should allow paid → refunded transition
  - Escrow State Machine › should allow paid → released transition
  - Escrow State Machine › should allow pending → cancelled transition
  - Escrow State Machine › should allow pending → paid transition
  - Escrow State Machine › should log rejected transitions to audit table
  - Escrow State Machine › should log terminal state violations
  - Escrow State Machine › should reject any transition FROM cancelled (terminal state)
  - Escrow State Machine › should reject any transition FROM refunded (terminal state)
  - Escrow State Machine › should reject any transition FROM released (terminal state)
  - Escrow State Machine › should reject pending → disputed (invalid transition)
  - Escrow State Machine › should reject pending → refunded (invalid transition)
  - Escrow State Machine › should reject pending → released (invalid transition)
  - Escrow State Machine › should return 404 for non-existent escrow
  - Escrow State Machine › should throw for invalid target status
  - Inquiry State Machine › should allow pending → closed transition
  - Inquiry State Machine › should allow pending → offer_received transition
  - Inquiry State Machine › should reject pending → accepted (invalid)
  - Inquiry State Machine › should reject transitions from completed (terminal)
  - Offer State Machine › should allow poslana → sprejeta transition
  - Offer State Machine › should allow poslana → zavrnjena transition
  - Offer State Machine › should reject sprejeta → zavrnjena (terminal)
  - State Machine Integration › should reject unknown resource type
  - State Machine Integration › should work with actual API flow
- `app/api/admin/leads/__tests__/leads.test.ts`: 11
  - Lead Management API › GET /api/admin/leads - List Leads › should list leads with status filter
  - Lead Management API › GET /api/admin/leads - List Leads › should reject unauthorized requests
  - Lead Management API › GET /api/admin/leads - List Leads › should support pagination
  - Lead Management API › POST /api/admin/leads - Create Lead › should create a new lead manually
  - Lead Management API › POST /api/admin/leads - Create Lead › should reject missing required fields
  - Lead Management API › POST /api/admin/leads - Create Lead › should reject unauthorized requests
  - Lead Management API › POST /api/admin/leads/approve - Bulk Approve › should approve leads in bulk
  - Lead Management API › POST /api/admin/leads/approve - Bulk Approve › should reject invalid status
  - Lead Management API › POST /api/admin/leads/approve - Bulk Approve › should require ids array
  - Lead Management API › POST /api/admin/leads/auto-process - AI Evaluation › should process leads with AI evaluation
  - Lead Management API › POST /api/admin/leads/auto-process - AI Evaluation › should return empty if no leads to process
- `__tests__/marketplace/coreFlow.test.ts`: 7
  - Core Marketplace Flow › Step 1 — Anonymous user submits povpraševanje › POST /api/povprasevanje/public → 200 with an id
  - Core Marketplace Flow › Step 1 — Anonymous user submits povpraševanje › inserts into povprasevanja with correct schema (mock path)
  - Core Marketplace Flow › Step 1 — Anonymous user submits povpraševanje › rejects disposable email addresses
  - Core Marketplace Flow › Step 1 — Anonymous user submits povpraševanje › rejects honeypot-filled submissions (bot protection)
  - Core Marketplace Flow › Step 1 — Anonymous user submits povpraševanje › rejects missing required fields
  - Core Marketplace Flow › Step 4 — Obrtnik submits ponudba › rejects ponudba where obrtnik_id does not match authenticated user (403)
  - Core Marketplace Flow › Step 5 — Naročnik receives notification › returns { success: true } when insert succeeds
- `__tests__/contract/povprasevanje-compatibility.contract.test.js`: 3
  - Povprasevanje payload compatibility contract › accepts and maps modern request fields for authenticated create
  - Public create fallback insert compatibility contract › keeps response shape for public create locked to { success, id }
  - Public create fallback insert compatibility contract › tries modern insert first then falls back to legacy payload on schema mismatch
- `__tests__/contract/agent-response-shapes.contract.test.js`: 2
  - Agent endpoint inventory contract (success/error/auth + plain JSON) › all scoped endpoints keep legacy { error } branches and explicit 401 auth denied shape
  - Phase-1 dual-shape compatibility (offer-comparison/task-description/video-diagnosis) › auth/tier/business logic constraints remain: auth checks kept, no new tier checks introduced
- `__tests__/contract/connect-account-lookup.contract.test.js`: 2
  - connect account lookup matrix › 6) canonical partner lookup prefers obrtnik_profiles
  - connect account lookup matrix › 7) legacy fallback lookup works via partners when canonical mapping is missing
- `__tests__/contract/offers-response-compat.contract.test.js`: 2
  - Ownership and non-owner denial contract › createOffer enforces request ownership and denies non-owners
  - Ownership and non-owner denial contract › createPonudba enforces obrtnik profile ownership and denies non-owners
- `__tests__/escrow/jobProcessorRouting.test.ts`: 2
  - processJob active routing › covers all actively enqueued job types without unknown-job fallthrough
  - processJob active routing › fails fast for notify_dispute_resolved until worker exists
- `__tests__/performance/dbQueryPerformance.test.ts`: 2
  - DB Query Performance › agent_logs query by user_id uses index
  - DB Query Performance › ownership check query uses primary key lookup
- `__tests__/unit/state-machine/onboarding-state-machine.test.ts`: 2
  - transitionOnboardingState › handles backfilled user with legacy "blocked" state transitioning to active
  - transitionOnboardingState › handles backfilled user with legacy "completed" state
- `__tests__/contract/agent-access-policy.contract.test.js`: 1
  - Tier matrix remains unchanged (free/basic/pro equivalent -> start/pro/elite) › preserves configured limits and does not mutate billing/tiers in this change
- `__tests__/contract/api-response-policy-guard.contract.test.js`: 1
  - API response policy guard (mutating endpoints) › all non-allowlisted mutating routes use canonical helper or compatibility ok-shape
- `__tests__/contract/stripe-subscription-webhook-handlers.contract.test.js`: 1
  - Stripe subscription webhook handlers matrix › 3) customer.subscription.updated -> syncs active tier with null userId path
- `__tests__/contract/subscription-service-mapping.contract.test.js`: 1
  - subscriptionService mapping + sync matrix › 9) subscription status sync updates both profiles and obrtnik_profiles
- `__tests__/escrow/emailFlow.test.ts`: 1
  - email job routing and queue fail-fast › throws in production when qstash is missing
- `__tests__/escrow/envQstashValidation.test.ts`: 1
  - QStash production env validation › throws in production when required QStash env vars are missing
