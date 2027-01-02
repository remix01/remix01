# Poročilo o preverjanju AI arhitekture

> Zadnji commiti, GO/NO-GO, postopek združevanja, pregled produkcijskih dnevnikov in ločene odobritve: [`AI_RELEASE_APPROVAL.md`](AI_RELEASE_APPROVAL.md). Spodnje številke testov veljajo za takrat navedene commite.

## Staging in P0 (2. 1. 2027)

Staging je ločen: meritev izhodnih klicev kaže bazo `pvjzrfvwaoajcycdcgtq.supabase.co` in testni Redis, produkcija uporablja druga naslova. AI je nadomestna funkcija na testni bazi. **Izjema:** #886 temelji na `main`, kjer je RAG še privzeto vklopljen, zato je preizkus sprožil 6 pravih klicev OpenAI za vektorje (`text-embedding-3-small`) za tri izmišljene naslove povpraševanj. Strošek je zanemarljiv, a klici niso bili odobreni. Objava #885 pri isti poti ni poklicala OpenAI. Uporabljeni so bili štirje izmišljeni uporabniki; po preizkusu so izbrisani, število vrstic v vseh tabelah je enako kot prej, alias `staging` je vrnjen na prejšnjo objavo. Produkcijska baza ni bila brana.

| PR | Staging | Jest | Novi padci po imenih |
|---|---|---|---|
| osnova `main` `010767a2` | iskanje mojstrov zavrne tudi lastnika (403) | 1654 | – |
| #886 | prej 7/10, po popravku 13/13 | 1689 | 0 |
| #885 | 44/44 | 1770 | 0 |
| #884 | 35/35 | 1683 | 0 |
| #875 po pregledu Codex | ni preizkušeno | 1735 | 0 |
| vseh pet skupaj, končni commiti | ni preizkušeno; build in tipi uspešni | 1916 | 0 |

- **#884:** 40 iskanj brez obvestil, dodelitev, `matching_logs` in AI porabe.
- **#885:** nič izhodnih klicev k OpenAI, E2B ali LangSmith. Cron z veljavno skrivnostjo je preverjen samo z enotnim testom.
- **Štiri nove zastavice v produkciji:** v dnevniku sprememb Vercela ni nobenega dodajanja teh imen. Tri imena so nastala šele v #885. `AI_SANDBOX_ENABLED` na `main` že obstaja in privzeto **dovoli** izvajanje kode; #885 to obrne.
- **Ni preizkušeno:** pravi AI, celotna oddaja povpraševanja z e-poštnimi opomniki, `materials` in `job-summary` na stagingu (tam izklopljena).

**Vrstni red:** #886, #885, #884, #874, #875. V tem vrstnem redu ni konfliktov.

## Faza 1 in #874/#875 (2. 1. 2027, pred stagingom)

Nič od spodnjega ni združeno ali vklopljeno. Produkcijska baza ni bila brana, staging ni bil uporabljen, klicev k ponudnikom AI ni bilo.

| PR | Testi | Novi padci po imenih | Tipi, lint | Build |
|---|---|---|---|---|
| osnova `main` `81b0ad3` | 1653 | – | – | – |
| #884 | 1682 | 0 | uspešno | uspešno |
| #885 | 1770 | 0 | uspešno | uspešno |
| #874 z novim `main` | 1686 | 0 | tipi uspešno | zajet v #875 |
| #875 z novim #874 | 1730 | 0 | uspešno | uspešno |
| vsi štirje skupaj | 1876 | 0 | tipi uspešno | uspešno |

Povsod ostaja istih 63 padcev kot na `main`. To **ni** dokaz varnosti. Dokaz so naslednji testi:

| Trditev | Dokaz | Raven |
|---|---|---|
| Lastnik 200, gost 401, tujec 403, brez zapisov in obvestil | `match-route.test.ts` | TESTED |
| Vračilo in sprostitev plačila samo za upravičene; enkratna ob sočasnih zahtevah | `__tests__/security/*`, prava koda, nadomestna baza in Stripe | TESTED |
| Ti testi zaznajo okvaro | namerne okvare kode (preverjanje stranke, vloge, zaklep, filter lastnika) so jih podrle | VERIFIED |
| Od osmih sočasnih sprejemov ponudbe uspe natanko eden | `__tests__/sql/accept_ponudba_race.sh`, lokalni PostgreSQL 16 | VERIFIED lokalno |
| 100 rezervacij iz 20 povezav ne preseže meje (START 1, PRO 8, gosti 1,80 od 2 USD) | migraciji iz #874 na lokalnem PostgreSQL 16, pognani dvakrat | VERIFIED lokalno |
| Dvojna poravnava se šteje enkrat; `anon` in `authenticated` nimata dostopa | isto | VERIFIED lokalno |
| Ob preklopu na OpenAI se kvota porabi enkrat, vsak poskus ima svojo rezervacijo | `router.test.ts`, `quota-guard.test.ts` | TESTED |
| Napredne funkcije so brez zastavice izklopljene, tudi ob izpadu baze | `advanced-off.test.ts` | TESTED |

**BLOCKED ali neopravljeno:** pravi Claude (staging ima nadomestni ključ), staging za #884 in #885 (potreben dogovor z drugimi sejami), pregled vmesnika v brskalniku, primerjava slovenskih odgovorov OpenAI in Clauda.

### Ali je varno

| | GO | NO-GO |
|---|---|---|
| Pregled in združitev | glej vrstni red zgoraj; #874 z `off`, #875 z `false` | – |
| Vklop na produkciji | – | vse; `measure`, usmerjevalnik in vsaka napredna funkcija ločeno |

Vmesni preizkus #885 na stagingu s pravim modelom je priporočen pred združitvijo, ker spremeni, kje v vprašanju je kontekst.

---

## Pregled pred implementacijo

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

Med datotekami, ki se na `main` ne zaženejo, so `roleEscalation`, `attackVectors` in `raceConditions`. Popravljene so v #885.

## Kako deluje `architecture-gaps.test.ts`

`it.failing` opisuje pravilno vedenje in uspe samo, dokler vrzel obstaja. Ko je popravljena, test pade in ga je treba spremeniti v navaden `it`.

`pnpm jest __tests__/unit/ai/architecture-gaps.test.ts`

## Obseg branja in omejitve

- Od 184 dokumentov `.md` je v celoti prebranih vseh 13 naštetih in ožji krog dokumentov o agentih, stagingu, testih in izdajah. Povzetki guardrails, pravic in AI vzorcev so prebrani delno, v preostalih so bile iskane samo navedbe o AI. Dokumenti o e-pošti, SEO, PostHog in podobnem niso bili prebrani.
- Seznam spremenljivk v Vercelu je bil skrajšan (100 od 165), zato ni potrjeno, ali je na produkciji ključ za peskovnik (`E2B_API_KEY`).
- Neposreden dostop do Upstasha je iz tega okolja blokiran.
- Trditve o preizkusih #874 in #875 so iz opisov PR-jev in niso bile ponovljene.
