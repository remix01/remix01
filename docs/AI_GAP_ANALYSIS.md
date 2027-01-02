# Analiza vrzeli AI arhitekture

> Razdelki 1–4 opisujejo stanje na `main` pred fazo 1. Kaj je popravljeno in kaj ne, je v razdelku 5 (»Stanje po fazi 1«).

Stanje: 2. 1. 2027, `main` `81b0ad3` (isti commit teče na produkciji). Načrt: [`AI_ARCHITECTURE_COMPLETION_PLAN.md`](../AI_ARCHITECTURE_COMPLETION_PLAN.md). Dokazi: [`AI_VERIFICATION_REPORT.md`](AI_VERIFICATION_REPORT.md).

## Povzetek

- **Jedro deluje:** `lib/ai/orchestrator.ts` s kvotami, paketi, 4 bralnimi orodji in preverjanjem dostopa. To je osnova za dokončanje.
- **Druga plast ni povezana:** usmerjevalnik orodij, 5 vzorcev in sporočilno vodilo nimajo nobene poti, ki bi jih klicala. Dokumenti jih kljub temu imenujejo »production-ready«.
- **Ena funkcija je pokvarjena v živo:** `/api/agent/match` vsakega prijavljenega uporabnika zavrne s 403.
- **Nekaj naprednih funkcij je privzeto vklopljenih,** kar je v nasprotju z zahtevo.
- **Obseg je majhen:** v `ai_usage_logs` je na produkciji 33 klicev za skupaj približno 0,12 USD (nekatere poti se ne zapisujejo). Zato načrt daje prednost popravkom, ne novim zmogljivostim.

## 1. Kaj je implementirano in v rabi

| Del | Koda | Opomba |
|---|---|---|
| Orkestrator | `lib/ai/orchestrator.ts` | paket, kvota, seznam orodij na agenta, zanka orodij |
| Orodja za LLM | `lib/ai/tools.ts` | samo branje; model do baze nima dostopa, poizvedbe izvaja strežnik po preverjanju lastništva |
| Atomske kvote | `lib/rate-limit/ai-quota.ts` | v kodi privzeto izklopljene, **na produkciji vklopljene od 31. 12. 2026** |
| Concierge v1 | `/api/v1/concierge` | dnevna meja stroška za goste |
| HITL: tabela in pravice | `hitl_approvals` | RLS urejen; manjka vse ostalo (glej G9) |

## 2. Kaj je mock ali poenostavljeno

| Kje | Dejansko stanje |
|---|---|
| `/api/ai/categorize` | pravila po ključnih besedah, brez LLM, prijave in omejitve klicev |
| `/api/agent/pricing` | stalna pravila, prikazana kot »Ocena AI agenta« |
| `/api/ai/optimize-route` | najbližji sosed, vedno 20 min na postanek |
| `analyzeImage` | `suggestedCategories`, `estimatedComplexity`, `recommendations` so stalne vrednosti |
| `/api/ai/analyze-image` | zapiše stalnih 1500/500 žetonov in 0,015 USD |
| `FEATURE_AI_INSIGHTS` | večina obdelav je `TODO` |
| `lib/agent/orchestrator.ts` | zastarel prilagojevalnik; vedno vrne orodje `chat` |

## 3. Kaj ni verificirano

- Concierge: sled, dokazi in nabor ponudnikov (samo testi enot, glej `AUDIT_NOTES.md`).
- #874 in #875 s pravim Claudom (po navedbah v PR-jih). Pravi OpenAI na stagingu je po navedbi PR-ja uspel.
- RAG: od 33 zapisanih klicev na produkciji ga ni uporabil noben.

## 4. Kaj je privzeto izklopljeno in kaj ne

| Privzeto izklopljeno | Privzeto **vklopljeno**, v nasprotju z zahtevo |
|---|---|
| `CONCIERGE_TRACE/PLANNER/EVIDENCE/APPROVAL_ENABLED`, `LLM_POOL_ENABLED` | `AI_SANDBOX_ENABLED` (`lib/services/e2b-sandbox.ts:110`, izvajanje kode) |
| `AI_QUOTA_GUARD_ENABLED` (v kodi) | `/api/sandbox/chat`: nima zastavice |
| `ai_materials_agent`, `video_diagnosis`, `job_summary_ai` | `/api/ai/langchain`: nima zastavice |
| `AI_BUDGET_MODE`, `LLM_ROUTER_ENABLED` (v #874, #875) | RAG in semantični predpomnilnik: nimata zastavice |
| `EXTERNAL_PROVIDERS_*` | dnevni cron `backfill-embeddings` |

Dodatno: `FEATURE_*=1` obide preverjanje paketa PRO v `lib/feature-flags`; `agent_flags` so ob napaki baze vklopljene; `AI_FEATURE_ENABLED` je v `env.ts`, a ga nihče ne bere.

## 5. Vrzeli

Resnost: **V** visoka, **S** srednja, **N** nizka. Dokaz: **Z** zagon, **B** produkcijska baza (samo branje), **K** branje kode.

| # | Vrzel | Resnost | Dokaz |
|---|---|---|---|
| G1 | `/api/agent/match` preverja orodje `agent.match`, ki ga ni v registru pravic, zato vedno vrne 403. Kličeta ga `AgentMatchResults` in `InstantMatchPanel`. `agent_matches` ima 0 vrstic | V | Z, B |
| G2 | Vseh 6 orodij v `tool-router.ts` ima drugačna imena kot register pravic (`createInquiry` / `inquiry.create`), zato so vsa zavrnjena. Zavrnitev je varna, usmerjevalnik pa neuporaben | S | Z |
| G3 | `injectionGuard` zavrne navadno besedilo z `( ) ; & $`. Po popravku G1/G2 bi zavračal prave stranke | S | Z |
| G4 | RAG doda opis povpraševanja druge stranke v navodila modela brez čiščenja (telefon ostane viden). Zdaj brez posledic, ker je `tasks` prazna | V pred vklopom RAG | Z, B |
| G5 | RAG išče po `tasks` (0 vrstic). Povpraševanja so v `povprasevanja` (8 vrstic, brez stolpca za vektorje). Vektor ima 1 od 18 obrtnikov | S | B |
| G6 | Tabele `semantic_cache` ni ne na produkciji ne na stagingu. Predpomnilnik nikoli ne zadene, vektorje pa plačuje | S | B, K |
| G7 | Vektorji treh ponudnikov so v istem stolpcu brez oznake modela; med seboj niso primerljivi | S | K |
| G8 | Klici orodij se ne beležijo po imenu, parametrih in izidu, samo po številu. `agent_logs` ima 0 vrstic; `agentLogger` zapise drži v pomnilniku in jih lahko izgubi | V | K, B |
| G9 | HITL nima poti API, vmesnika, poteka veljavnosti in izvedbe po odobritvi. `wait` drži proces do 5 min | S | K |
| G10 | Brez zapisa v `ai_usage_logs`: `offer-comparison`, `scheduling`, `task-description`, `sandbox/chat`, `admin-briefing`. `langchain` zapiše 0. Delno rešuje #874 | V | K |
| G11 | `ownership.ts` bere stari tabeli `inquiries` in `offers`; do ponudbe spusti vsakega `partner`; ob manjkajočem ID-ju preverjanje preskoči. Zdaj nedosegljivo zaradi G2 | V pred popravkom G2 | K |
| G12 | Sheme orodij se ne ujemajo z izvedbo (`amount` / `priceOffered`), `acceptOffer` sheme nima, pisanje gre v `offers` namesto `ponudbe` | S | K |
| G13 | `/api/ai/chat` in `/api/agent/[agentType]` besedilo brskalnika vstavita v sistemska navodila; prvi nima omejitve dolžine | S | K |
| G14 | Imena modelov so zapisana na več mestih. Produkcija uporablja `claude-sonnet-4-6` in `claude-haiku-4-5-20251001` ob `lib/ai/models.ts` | N | K, B |
| G15 | Trije načini preklopa ponudnika: `lib/llm/pool.ts`, `lib/ai/providers.ts`, usmerjevalnik v #875. Odklopnik velja za en strežniški proces | S | K |
| G16 | Brez klicatelja: `lib/ai/patterns/*`, `extended-orchestrator`, `super-agent`, `e2b`, `morph`, `warp-grep` in agenti vodila v `lib/agents/*`. `dynamic-spawn` kliče Claude mimo kvote | N, dokler ni klican | K |
| G17 | Dokumenti navajajo omejitve 10/100, koda ima druge; `/api/agent/chat` piše 100, velja 200 | N | K |
| G18 | Na produkciji obstaja spremenljivka `UPSTASH_REDIS_RESET_TOKEN` (verjetno tipkarska napaka). Koda je ne bere; Redis se povezuje z drugim parom | N | Vercel, imena |

### Stanje po fazi 1 (2. 1. 2027)

**IMPLEMENTED**: koda je napisana. **CONNECTED**: kliče jo resnična pot. **TESTED**: avtomatski test z nadomestki. **VERIFIED**: dokazano s pravo storitvijo ali bazo. GO pomeni »pripravljeno za pregled in združitev«, ne »vklopi na produkciji«.

| # | Datoteka | Popravek | Test | Stanje | Odločitev |
|---|---|---|---|---|---|
| G1 | `app/api/agent/match/route.ts`, `lib/agent/liftgo-agent.ts`, `lib/agent/permissions/*` | #884 | `unit/matching/match-route.test.ts` (29); staging in brskalnik 35/35 | IMPLEMENTED, CONNECTED, TESTED, VERIFIED na stagingu | **GO** |
| G2 | `lib/agent/tool-router.ts` | faza 3, PR E | `architecture-gaps.test.ts` (`it.failing`) | ni popravljeno; vsa orodja so varno zavrnjena (`security/roleEscalation`) | **NO-GO** do sledi (G8) |
| G3 | `lib/agent/guardrails/injectionGuard.ts` | #885 | `unit/guardrails/injectionGuard.test.ts` | IMPLEMENTED, CONNECTED, TESTED | **GO** |
| G4 | `lib/ai/rag.ts`, `lib/ai/tools.ts` | #885: samo lastna povpraševanja, prekriti kontakti, privzeto OFF | `unit/ai/advanced-off.test.ts`, `tool-access.test.ts` | IMPLEMENTED, TESTED; izklopljeno | **GO** za kodo, **NO-GO** za vklop |
| G5 | `lib/ai/rag.ts` | faza 5 | – | ni popravljeno | **NO-GO**, premalo podatkov; **BLOKADA**: iskanje v bazi mora prej filtrirati lastnika |
| G6 | `lib/ai/semantic-cache.ts` | #885 ga privzeto izklopi, zato vektorjev ne plačuje več | `advanced-off.test.ts` | izklop TESTED; tabele ni | **NO-GO** za vklop |
| G7 | `lib/ai/rag.ts` | faza 5 | – | ni popravljeno | **NO-GO** |
| G8 | `lib/observability/agentLogger.ts` | faza 3, PR D | – | ni popravljeno | naslednji korak, čaka odobritev |
| G9 | `hitl_approvals`, `lib/ai/patterns/human-in-the-loop.ts` | faza 4 | – | ni popravljeno | **NO-GO** |
| G10 | `lib/ai/budget.ts` | #874 zapiše vsak plačljiv klic prijavljenih, admina in opravil | `unit/ai/budget.test.ts`; lokalni PostgreSQL | IMPLEMENTED, CONNECTED, TESTED; SQL VERIFIED | **GO** z `off`; `measure` ločeno |
| G11 | `lib/agent/permissions/ownership.ts`, `lib/agent/permissions/index.ts` | #886: ponudba pripada svojemu mojstru, naročniku ali skrbniku; manjkajoč ID je zavrnjen. Primer `inquiry` še bere staro tabelo (PR E) | `unit/ai/quote-access.test.ts` (36) | IMPLEMENTED, TESTED; orodja ostajajo nedosegljiva zaradi G2 | **GO** za #886 |
| G19 | `app/api/agent/quote-generator/route.ts`, `app/api/agent/materials/route.ts`, `lib/ai/request-access.ts` | #886: mojster samo odprta ali njemu dodeljena povpraševanja, pred kvoto, RAG, AI in zapisom | `unit/ai/quote-access.test.ts`; staging prej 7/10, zdaj 13/13 | IMPLEMENTED, CONNECTED, TESTED; `quote-generator` VERIFIED na stagingu, `materials` samo TESTED | **GO** |
| G12 | `lib/agent/guardrails/schemaGuard.ts`, `lib/agent/tools/*` | faza 3, PR E | – | ni popravljeno, nedosegljivo | **NO-GO** |
| G13 | `lib/ai/orchestrator.ts`, `lib/ai/untrusted.ts`, `app/api/agent/*`, `app/api/ai/chat` | #885 | `advanced-off.test.ts` | IMPLEMENTED, CONNECTED, TESTED; staging z lažnim AI, s pravim modelom ne | **GO** |
| G14 | `lib/ai/models.ts` | faza 2, pozneje | – | ni popravljeno | brez tveganja |
| G15 | `lib/llm/router.ts` | #875 za prijavljene; `chat()` v `providers.ts` obdrži svoj preklop | `unit/llm/router.test.ts` | IMPLEMENTED, CONNECTED, TESTED; OpenAI VERIFIED po navedbi PR-ja, pravi Claude ne | **GO** z `false` |
| G16 | `lib/ai/patterns/*` | faza 6; izvajanje kode v #885 privzeto OFF | `advanced-off.test.ts` | nepovezano | **NO-GO** |
| G17 | dokumenti | faza 6 | – | ni popravljeno | – |
| G18 | Vercel | spremenljivko preveri lastnik | – | – | – |

Preverjeno in **ni vrzel**: uporabnik si ne more sam spremeniti paketa ali števca AI (`trg_protect_profile_columns`); v `ai_usage_logs` in `agent_logs` ne more pisati, ker ni ustrezne politike RLS; `archive_ai_usage_logs` navadnim uporabnikom ni dostopna.

## 6. Dokumenti, ki ne držijo več

`AI_ORCHESTRATOR_SUMMARY`, `_IMPLEMENTATION`, `_QUICK_REF`, `_DOCUMENTATION_INDEX`, `GUARDRAILS_*`, `PERMISSION_LAYER_*`, `ai-patterns/*` in razdelek o omejitvah v `CLAUDE.md`. Odločitev v `ORCHESTRATOR_DECISION.md` (obdržimo `lib/ai/*`) je pravilna in velja tudi tu.
