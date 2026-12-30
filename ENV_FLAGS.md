# Feature flagi AI Concierge

Vklopi samo vrednost `true`; vse drugo je izklopljeno. Po spremembi na Vercelu je potreben nov deploy.

| Flag | Privzeto | Učinek | Pogoj |
|---|---|---|---|
| `CONCIERGE_TRACE_ENABLED` | `false` | Zapisuje dogodke in odpre `GET /api/concierge/trace/[requestId]` | migracija `migrations_after_release/20261225100000_exploration_events.sql` |
| `CONCIERGE_PLANNER_ENABLED` | `false` | Načrtovalec in vzporedno iskanje mojstrov; ob napaki obstoječa logika. Samo `/api/ai/concierge` | |
| `CONCIERGE_TRACE_RESPONSE_ENABLED` | `false` | Doda `_trace.requestId` v odgovor; na `/api/ai/concierge` edini način, da odjemalec izve ID. Na `/api/v1/concierge` je ID vedno v `meta.request_id` | |
| `CONCIERGE_EVIDENCE_ENABLED` | `false` | Odpre `GET /api/concierge/evidence/[requestId]` | vklopljen TRACE; na `/api/ai/concierge` tudi PLANNER, sicer ni podatkov |
| `CONCIERGE_APPROVAL_ENABLED` | `false` | Nova povpraševanja so `pending`, mojstri niso obveščeni. **DEMO ONLY**, glej `AUDIT_NOTES.md` | migracija `migrations_after_release/20261225100100_povprasevanja_approval_state.sql`; brez nje oddaja povpraševanj **vrne napako 500** |
| `LLM_POOL_ENABLED` | `false` | Ob napaki prvega modela poskusi ponudnike po vrsti. Na `/api/v1/concierge` samo za prijavljene: ob napaki, izteku časa ali neveljavnem JSON gre vprašanje k naslednjemu ponudniku. Vse skupaj ostane v 50 s in v stroškovni meji enega vprašanja (`maxStructuredCost`) | |
| `LLM_ROUTER_ENABLED` | `false` | Ob izpadu Clauda prijavljenim odgovori OpenAI, na vseh poteh AI. Glej `docs/LLM_ROUTER.md` | `OPENAI_API_KEY` |

Atomske AI kvote (`AI_QUOTA_GUARD_ENABLED`, privzeto `false`): `docs/AI_QUOTAS.md`.

**Odstop od načrta, faza 2:** načrt je zahteval povezavo načrtovalca v obstoječi tok Concierge. Na `/api/v1/concierge`, ki jo uporablja widget, namerno **ni povezan** in `CONCIERGE_PLANNER_ENABLED` tam nima učinka. Ta pot že v enem klicu razbere kategorijo, kraj in nujnost ter poišče mojstre; drugi klic bi dodal strošek in čakanje. Manjka delitev opisa na več strok hkrati. Povezava zahteva izrecno potrditev.

Nastavitve za pool: `LLM_PROVIDER_ORDER` (privzeto `anthropic,openai`; možna sta še `gemini`, `ollama`), `OLLAMA_BASE_URL`, `OLLAMA_MODEL` (privzeto `llama3.1`). Ponudniki brez ključa se preskočijo.

## Preklop widgeta

| Spremenljivka | Privzeto | Učinek |
|---|---|---|
| `NEXT_PUBLIC_CONCIERGE_V1` | vklopljeno | Widget kliče `/api/v1/concierge`. Samo vrednost `false` ga vrne na `/api/ai/concierge`. Vrednost se vgradi ob gradnji, zato je po spremembi potreben nov deploy. |

## Zunanji izvajalci

Opis, viri in postopek vklopa: `docs/EXTERNAL_PROVIDERS.md`. Vklopi samo vrednost `true`.

| Flag | Privzeto | Učinek | Pogoj |
|---|---|---|---|
| `EXTERNAL_PROVIDERS_SYNC_ENABLED` | `false` | Tedenski prevzem podjetij iz registra AJPES | migracija `migrations_after_release/20261228120000_external_providers.sql` in `AJPES_HVD_API_KEY` |
| `EXTERNAL_PROVIDERS_ENABLED` | `false` | Pri manj kot 3 ustreznih partnerjih prikaže ločeno skupino zunanjih izvajalcev | uspešen prevzem |
