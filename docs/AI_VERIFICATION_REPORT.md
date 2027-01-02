# Poročilo o preverjanju AI arhitekture

Datum: 2. 1. 2027, commit `81b0ad3`. Poročilo opisuje **stanje pred implementacijo**. Na produkciji in stagingu so bile izvedene samo bralne poizvedbe (števila, sheme, imena spremenljivk); klicev k ponudnikom AI ni bilo.

**VERIFIED:** dokazano z zagonom ali s podatki okolja. **DEMO ONLY:** koda obstaja, v rabi ali s pravimi podatki ni dokazana. **BLOCKED:** brez popravka ali odločitve ne deluje oziroma je ni mogoče preveriti.

## VERIFIED

| Del | Dokaz |
|---|---|
| Kvote, dostop do orodij, pravice HITL, Concierge, nabor ponudnikov (logika) | testi enot, z nadomestki za zunanje storitve |
| Neznano orodje je zavrnjeno tudi za vlogo `system` | `architecture-gaps.test.ts` |
| Atomske kvote so na produkciji vklopljene | Vercel: `AI_QUOTA_GUARD_ENABLED=true` od 31. 12., pozneje sta bili narejeni novi objavi |
| Redis na produkciji se vzpostavi | dnevnik `[Redis] Client initialized`. Strogost kvot pod obremenitvijo na produkciji ni bila preizkušena |
| AI pomočnik na produkciji odgovarja | zadnji zapis v `ai_usage_logs` 1. 1. 2027; v treh dneh ni napak ponudnika v dnevniku |
| Zaščita paketa in števca AI v `profiles` | definicija sprožilca v produkcijski bazi |

## DEMO ONLY

| Del | Kaj manjka |
|---|---|
| Concierge: sled, dokazi, načrtovalec, odobritev | tabela `exploration_events` ne obstaja na nobenem okolju; glej `AUDIT_NOTES.md` |
| 5 AI vzorcev, HITL, sporočilno vodilo | nobena pot jih ne kliče |
| RAG | 0 od 33 zapisanih klicev ga je uporabilo; `tasks` je prazna |
| Peskovnik, `langchain` | brez preizkusa s pravim ključem v tem pregledu |
| Kategorizacija, ocena cene, pot | pravila, ne AI |

## BLOCKED

| Del | Razlog | Kaj odblokira |
|---|---|---|
| `/api/agent/match` | 403 za vsakogar (zagnan isti klic pravic kot v poti) | faza 1 |
| Usmerjevalnik orodij | 403 za vseh 6 orodij | faza 3 |
| Semantični predpomnilnik | tabela ne obstaja | odločitev v fazi 5 |
| #874, #875 na produkciji | čakata na merge; pravi Claude po navedbi PR-jev ni preizkušen | odobritev |
| Preverjanje novih funkcij na stagingu s pravimi ponudniki | implementacije še ni | odobritev faze 1 |

## Zagnani testi

| Preverjanje | Rezultat |
|---|---|
| `tsc --noEmit` | brez napak |
| AI, LLM, Concierge in agentni testi | 308 uspešnih, 3 padli (pogodbena testa `agent-access-policy`, `agent-response-shapes`) |
| Celoten Jest | 1594 uspešnih, **63 padlih**; število je enako znani osnovi v `docs/TEST_BASELINE.md`. 10 datotek se ne zažene |
| Novi `architecture-gaps.test.ts` | 12 uspešnih, od tega 11 označuje znane vrzeli (`it.failing`) |

Med datotekami, ki se ne zaženejo, so `roleEscalation`, `attackVectors` in `raceConditions`. Zato varnost pravic **ni** pokrita s temi testi; popraviti jih je treba pred fazo 3.

## Kako deluje `architecture-gaps.test.ts`

`it.failing` opisuje pravilno vedenje in uspe samo, dokler vrzel obstaja. Ko je popravljena, test pade in ga je treba spremeniti v navaden `it`.

`pnpm jest __tests__/unit/ai/architecture-gaps.test.ts`

## Obseg branja in omejitve

- Od 184 dokumentov `.md` je v celoti prebranih vseh 13 naštetih in ožji krog dokumentov o agentih, stagingu, testih in izdajah. Povzetki guardrails, pravic in AI vzorcev so prebrani delno, v preostalih so bile iskane samo navedbe o AI. Dokumenti o e-pošti, SEO, PostHog in podobnem niso bili prebrani.
- Seznam spremenljivk v Vercelu je bil skrajšan (100 od 165), zato ni potrjeno, ali je na produkciji ključ za peskovnik (`E2B_API_KEY`).
- Neposreden dostop do Upstasha je iz tega okolja blokiran.
- Trditve o preizkusih #874 in #875 so iz opisov PR-jev in niso bile ponovljene.
