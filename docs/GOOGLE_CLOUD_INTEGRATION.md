# Google Cloud in LiftGO

Stanje 31. 12. 2026, `main` na `0b5ba6b`. Produkcija je bila samo brana. Oznaka **NOT VERIFIED** pomeni, da
podatek ni bil dosegljiv, ne da je v redu.

## Povzetek

- **Google Cloud: NOT VERIFIED.** Seja nima prijave (`CREDENTIALS_MISSING`). Ukazi za pregled so v razdelku 7.
- LiftGO od Googla uporablja Geocoding, Gemini samo kot rezervo in prijavo Google. Modele rezerve je
  zamenjal #876. Geocoding z novim ključem na stagingu deluje (2. 1. 2027). Google sprejme
  tudi produkcijski ključ; delovanje po objavi NOT VERIFIED.
- V geokodiranju je bilo več napak. Popravljene so v tej veji (PR A).
- **Cloud Run zdaj ni potreben.** Največje opravilo (AJPES) se izteče v omejitvi Vercela.
- Najkrajša pot do boljšega ujemanja ni Google, ampak podatki: od 10 preverjenih mojstrov jih ima kraj,
  kategorijo in razpoložljivost samo 6.

## 1. Google Cloud

| Vprašanje | Stanje |
|---|---|
| Namembnost `chromatic-realm-491207-v7`, API-ji, IAM, servisni računi, ključi | NOT VERIFIED |
| Obračun, krediti, poraba, kvote, proračuni | NOT VERIFIED |
| Cloud Setup Host Project, Hybrid Connectivity Project | NOT VERIFIED. Po Googlovi predlogi sta namenjena skupnemu omrežju (Shared VPC) in povezavi z lastnim omrežjem (VPN, Interconnect). LiftGO v kodi ne uporablja nobenega. Strošek nastane, če v njiju tečejo viri, na primer VPN, Interconnect ali NAT |
| Povezava z Vercelom | v kodi ni OIDC/WIF niti servisnega računa; uporabljajo se samo ključi API |
| Prijava Google prek Supabase | 4 povezani računi, zadnja prijava 25. 5. 2026; trenutno delovanje NOT VERIFIED |

## 2. LiftGO

IMPLEMENTED = koda obstaja; CONNECTED = v produkciji je dosegljiva in nastavljena; TESTED = samodejni testi;
VERIFIED = potrjeno na pravih podatkih.

| Funkcija | Stanje | Opomba |
|---|---|---|
| Lokalna geografija (`lib/geo/slovenia.ts`) | IMPLEMENTED, CONNECTED, TESTED, VERIFIED | 124 krajev s pošto; vsi kraji v produkciji so v njej |
| Google Geocoding | IMPLEMENTED, TESTED, na stagingu VERIFIED (ta veja) | Google produkcijski ključ sprejme; po objavi NOT VERIFIED |
| Ujemanje mojstrov | IMPLEMENTED, CONNECTED, TESTED, VERIFIED | 2 zapisa v `matching_logs`, povprečno 224 ms |
| Zunanji izvajalci iz AJPES | IMPLEMENTED, TESTED, **NOT CONNECTED** | v produkciji ni tabel in ne zastavic; ključ `AJPES_HVD_API_KEY` je nastavljen |
| AI Concierge (`/api/v1/concierge`) | IMPLEMENTED, CONNECTED, TESTED | Claude |
| `/api/agent/chat` | IMPLEMENTED, CONNECTED, TESTED | Claude |
| Gemini, besedilo in slike | CONNECTED | #876 je v `main`: `gemini-3.5-flash-lite` namesto ugasnjenega `gemini-1.5-flash` |
| Gemini, vektorji (`rag.ts`) | IMPLEMENTED, **ne deluje** | `text-embedding-004` je po ugotovitvi iz #876 ugasnjen |
| Skupni LLM router | NOT CONNECTED | #875, osnutek |
| Kvote / proračuni AI | IMPLEMENTED, izklopljeno / NOT CONNECTED | #873 združen, #874 osnutek |
| Google Koledar (`lib/mcp/calendar.ts`) | IMPLEMENTED | `GOOGLE_CLIENT_ID` NOT VERIFIED |
| Programmable Search | NOT CONNECTED | samo spremenljivka; API se ugasne 1. 1. 2027 |
| Opravila cron | IMPLEMENTED, CONNECTED | 17 na Vercelu, zaklep v Redisu |

### Spremenljivke (samo prisotnost)

Seznam z Vercela je bil odrezan: vidnih je bilo 100 od 157 zapisov.

| Ime | Produkcija | Staging |
|---|---|---|
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | DA (po `/api/health`) | DA (od 31. 12. 2026; Anthropic nadomestni) |
| `GOOGLE_MAPS_API_KEY` | DA, skupaj s Preview in Development | DA, od 2. 1. 2027 ločen vpis |
| `GOOGLE_PROJECT_ID`, `GOOGLE_SEARCH_ENGINE_ID` | DA | DA, ista spremenljivka kot v produkciji |
| `GOOGLE_CLIENT_ID` | NOT VERIFIED | NE |
| `AJPES_HVD_API_KEY` | DA | NE |

### Podatki v produkciji

| | |
|---|---|
| Mojstri / preverjeni / primerni za ujemanje | 18 / 10 / 6 |
| Preverjeni brez kraja / brez kategorije | 1 / 3 |
| Območja dela (`service_areas`) | 0 |
| Povpraševanja / s koordinatami | 8 / 0 (Ljubljana 4, Kranj 4) |
| Poraba AI, vse skupaj | 28 klicev, 0,09 USD |
| Vektorji | 1 mojster, 0 nalog |

### Ugotovitve

| # | Napaka | Stanje |
|---|---|---|
| 1 | Geocoding ni bil omejen na Slovenijo; tuji kraj je lahko prepisal kraj povpraševanja | popravljeno |
| 2 | Brez časovne omejitve: oddaja povpraševanja je čakala na Google | popravljeno, 3 s |
| 3 | Pri več krajih z istim imenom je obveljal prvi | popravljeno, vrne »ni znano« |
| 4 | Plačljiv klic tudi za Ljubljano in druge znane kraje (3 od 4 klicateljev) | popravljeno |
| 5 | Zavrnjen ključ ali kvota nista pustila sledi | popravljeno, `geocoding_failed` brez naslova in ključa |
| 6 | »Slovenska cesta 2000, Ljubljana« je pomenilo Maribor, »1000 Bruselj, Belgija« Ljubljano | popravljeno |
| 7 | Navodila so za strežniški ključ zahtevala omejitev HTTP referrer, ki jo Google pri strežniških klicih zavrne | popravljeno v `VERCEL_GCP_ADVANCED_SETUP.md` |
| 8 | Ugasnjena modela Gemini; ključ Gemini v naslovu URL | #876 (vektorji ostanejo, PR D) |
| 9 | Vektorji različnih ponudnikov (OpenAI, Voyage, Gemini) gredo v isti indeks, krajši dopolnjeni z ničlami; niso primerljivi | odprto, PR D |
| 10 | Seznam 124 krajev ne pokrije vseh pošt; podjetja AJPES iz neznanih krajev se izpustijo | odprto, PR A2 |
| 11 | Tuji kraj s štirimestno pošto brez navedene države (»8000 Zürich«) se še prepozna kot naš | odprto, redko |
| 13 | Prejšnji ključ Maps ni imel dovoljenega Geocoding API (`REQUEST_DENIED`) | odpravljeno z novim ključem 2. 1. 2027, preverjeno na stagingu in z vpisom, ki ga Preview deli s produkcijo; produkcija ga uporabi šele z novo objavo |
| 14 | Staging, Preview in produkcija so si delili en vpis ključa Maps | staging ima od 2. 1. 2027 svojega; Preview ga še deli s produkcijo. Ali se vrednosti razlikujeta, NOT VERIFIED |
| 15 | `/api/registracija-mojster` specialnosti in območja dela ne zapiše v profil, le v metapodatke prijave; mojster zato ostane brez kategorije in kraja | popravljeno v #878 |
| 12 | Tabele `locations` v produkciji ni; poenotenje imen krajev prek nje ne deluje | odprto |

### Pravila ujemanja, kot so

Kategorija, preverjenost, razpoložljivost in razdalja izločajo; nato točke za razdaljo, odzivnost, oceno in dejavnost
ter množitelj paketa. Radij se razširi **enkrat, na 150 %, največ 75 km**. Stopenj 15/30/50/75 km v kodi ni: to so meje
točkovanja. Zunanji izvajalci imajo svojih 25 km. Sprememba ni predlagana, dokler je mojstrov 6. Zunanji izvajalci so v
kodi, API-ju in prikazu ločeni od partnerjev, status `verified` jim baza zavrne.

## 3. Ciljna arhitektura

```
 brskalnik ──► Vercel (fra1) ──► Supabase  (edini vir resnice)
                  │
                  ├─ kraj ──► slovenia.ts ──neznan──► Google Geocoding (3 s) ──napaka──► vpisano besedilo
                  │
                  ├─ ujemanje ──► partnerji ──manj kot 3──► external_providers ◄─tedensko─ cron ◄── AJPES
                  │
                  └─ AI ──► kvota #873 ──► proračun #874 ──► router #875 ──► Claude
                                                                  ├──► OpenAI
                                                                  └──► Gemini (PR B, OIDC, EU)
 Vercel Cron / QStash ──► /api/cron/*, /api/jobs/process
```

### Gemini (predlog za PR B)

- Tretji ponudnik v `lib/llm/router.ts` (#875). Claude ostane privzet. Čaka na #874, #875, #876.
- `gemini-3.5-flash-lite`: splošno dostopen, umik najprej 21. 7. 2027, na Vertex AI dosegljiv na lokaciji `eu` z obdelavo v EU.
  Globalna lokacija tega ne jamči. Z navadnim ključem (`generativelanguage.googleapis.com`) kraja obdelave ne izberemo,
  zato naj bo produkcija prek Vertex AI.
- Concierge kategorijo, kraj in nujnost že razbere v istem klicu kot odgovor. Ločen klic Gemini bi strošek povečal.
  Smiselna prva uporaba je rezerva, druga analiza slik.
- Politika zasebnosti Google navaja za kraj in prijavo, **ne pa za AI**. Dopolnitev je pogoj za vklop.

### Vercel ↔ Google Cloud (OIDC)

| | Staging | Produkcija |
|---|---|---|
| Projekt GCP | ločen | ločen |
| Izdajatelj | `https://oidc.vercel.com/<ekipa>` | isti |
| Dovoljeni `sub` | `owner:<ekipa>:project:v0-liftgo-platform-concept:environment:staging` | `…:environment:production` |
| Servisni račun | `liftgo-ai-staging` | `liftgo-ai-prod` |
| Vloga | `roles/aiplatform.user` | ista |

Brez ključev JSON. Pred pogojem preverite dejanski `sub` v žetonu.
Potrebni API-ji: `geocoding-backend`, `aiplatform`, `iamcredentials`, `sts`. Places ni potreben.
Prihodnja imena: `GCP_PROJECT_NUMBER`, `GCP_WORKLOAD_POOL_ID`, `GCP_WORKLOAD_PROVIDER_ID`, `GCP_SERVICE_ACCOUNT_EMAIL`, `GCP_LOCATION`.

## 4. Vercel/QStash ali Cloud Run

| Opravilo | Danes | Predlog |
|---|---|---|
| AJPES Worker | cron, do 300 s; prevzem okoli 75 s, 8 MB; zaklep, največ 3 zagoni na dan, vse v eni transakciji | ostane |
| Matching Worker | ob oddaji in v QStash, 0,2 s | ostane |
| AI Planner | koda obstaja, izklopljena | ostane na Vercelu |
| Evidence Worker | `matching_logs`, sled Concierge (izklopljena) | ostane |
| Health Worker | `health-sweep` vsakih 15 minut | ostane |
| Admin Briefing | `/api/ai/admin-briefing` na zahtevo | ostane; samo predlogi |

Cloud Run je smiseln, ko opravilo preseže 300 s ali pomnilnik funkcije, na primer pri registru s samostojnimi podjetniki.
Takrat se isti cron na Vercelu ugasne, da ne teče dvakrat.

## 5. Stroški (ocena, USD na mesec)

Predpostavke na povpraševanje: 3 kratki klici Gemini (1.500 vhodnih, 300 izhodnih žetonov), 1 analiza slike (1.500 / 600),
3 klici Geocoding pri 30 % povpraševanj z neznanim krajem.

| Povpraševanj | Gemini, EU | Geocoding | Cloud Run (tedenski AJPES) | Scheduler (1 opravilo) |
|---|---|---|---|---|
| 100 | 0,61 | 0 | 0 | 0 |
| 1.000 | 6,11 | 0 | 0 | 0 |
| 10.000 | 61,05 | 0 | 0 | 0 |

- Gemini 3.5 Flash-Lite zunaj globalne lokacije: 0,33 vhod / 2,75 izhod na milijon žetonov.
- Geocoding: 10.000 klicev na mesec brezplačno, nato od 5 USD na 1.000. Cenik za EGP NOT VERIFIED.
- Cloud Run Jobs: brezplačnih 240.000 vCPU-s in 450.000 GiB-s. Frankfurt je dražji razred, Belgija in Nizozemska osnovni.
- Cloud Scheduler: 3 opravila brezplačno. Places ni predviden. Omrežje in dnevniki: NOT VERIFIED, pri tem obsegu zanemarljivo.

**Zaščita stroškov:** proračun za staging 10 USD z opozorili 50/90/100 % samo opozarja. Trdo omejijo dnevna kvota Geocoding
(predlog 300 na dan, v mesecu pod brezplačno mejo), kvota zahtev Vertex AI in `AI_BUDGET_MODE=enforce` iz #874.

**Hramba:** koordinate iz Google Geocoding se smejo hraniti največ 30 dni, zato se ne zapisujejo. Trajne koordinate naj bodo iz GURS
(pogoji uporabe še NOT VERIFIED).

## 6. PR-ji

| PR | Vsebina | Pogoj | Ocena |
|---|---|---|---|
| **A** | geocoding in prepoznava krajev (ta veja) | pregled | **GO** za kodo; geocoding začne delovati po popravku ključa |
| A2 | vse slovenske pošte iz odprtega vira | potrjena licenca | GO za pripravo |
| B | Gemini prek Vertex AI v routerju | #874, #875, #876; dostop do GCP; politika zasebnosti | NO-GO |
| C | Cloud Run | dokazana potreba | NO-GO |
| D | en model za vektorje in ponovno indeksiranje | po B | NO-GO; vektor je danes en sam, zato bo zamenjava poceni |

Aktivacija česar koli novega v produkciji: **NO-GO**.

### Preizkusi PR A

| Preizkus | Izid |
|---|---|
| Ljubljana, Bled, Kranj, Celje, Maribor brez klica Googla | PASS |
| Tujina, dvoumen kraj, neznan kraj, naslov s štirimestno številko | PASS |
| Zavrnjen ključ, presežena kvota, HTTP 503, iztek časa: iskanje teče naprej | PASS (nadomestni odgovori) |
| Registrirani proti zunanjim izvajalcem (obstoječi testi) | PASS |
| TypeScript, ESLint spremenjenih datotek, produkcijski build | PASS |
| Vsi testi Jest | FAIL: 63 padcev, istih kot na `main` (1614 uspešnih) |
| ESLint `lib`, `app/api`, `__tests__/unit` na `main` | FAIL: 5 napak v datotekah, ki jih PR ne spreminja |
| Staging, pravi klic Googla z novim ključem: Voklo dobi mojstre iz Ljubljane, 18,9 km | PASS (2. 1. 2027; s prejšnjim ključem `REQUEST_DENIED`) |
| Staging, pravi klic: dvoumen kraj (Gradišče) in izmišljen kraj ostaneta brez mojstrov in z vpisanim besedilom | PASS |
| Staging, izpad: ob zavrnjenem ključu se povpraševanje shrani z vpisanim krajem (0,7–1,3 s) | PASS |
| Pravi Google z napačnim ključem; strežnik ne odgovori (3,0 s); ni omrežja | PASS, lokalno |
| Staging, javni API in obrazec s prijavo v brskalniku; četrta oddaja v 10 minutah zavrnjena | PASS |
| Staging, razvrščanje: Ljubljana 89 in 85, Kranj (23,3 km) 75; Bled → Kranj; Maribor → samo Maribor; tujina → nihče | PASS |
| Staging, e-pošta mojstrom | NOT RUN: zaščita stagingu dovoli le testne naslove |
| Gemini, hkratni klici, dvojni zagon workerja | NOT RUN: sodi v PR B in C |

### Rollback

PR A: `git revert`, brez migracij in novih nastavitev. Geocoding se izklopi z odstranitvijo `GOOGLE_MAPS_API_KEY` in novo objavo;
iskanje potem uporablja samo lokalni seznam.

## 7. Pregled Google Clouda (samo branje)

V Cloud Shell, z računom organizacije. Ukazi ne izpišejo vrednosti ključev.

```bash
P=chromatic-realm-491207-v7
gcloud projects list --format="table(projectId,name,createTime,labels)"
gcloud services list --enabled --project=$P --format="value(config.name)"
gcloud projects get-iam-policy $P --flatten="bindings[].members" --format="table(bindings.role,bindings.members)"
gcloud iam service-accounts list --project=$P
gcloud services api-keys list --project=$P --format="yaml(displayName,createTime,restrictions)"
gcloud billing projects list --billing-account=<ID>      # kateri projekti se obračunavajo
gcloud billing budgets list --billing-account=<ID>
```

Za Host in Hybrid projekt dodajte `gcloud compute vpn-tunnels list`, `gcloud compute interconnects list`,
`gcloud compute routers list` in `gcloud compute addresses list` s `--project`. Krediti in poraba po projektih so v konzoli: Billing → Credits, Reports.

## Viri

[Gemini, cene](https://cloud.google.com/vertex-ai/generative-ai/pricing) ·
[Gemini 3.5 Flash-Lite](https://docs.cloud.google.com/gemini/platform/models/gemini/3-5-flash-lite) ·
[življenjska doba modelov](https://docs.cloud.google.com/gemini/platform/models/model-versions) ·
[Cloud Run, cene](https://cloud.google.com/run/pricing) ·
[Cloud Scheduler, cene](https://cloud.google.com/scheduler/pricing) ·
[Maps, cene](https://developers.google.com/maps/billing-and-pricing/pricing) ·
[Maps, pogoji EGP](https://cloud.google.com/terms/maps-platform/eea/maps-service-terms) ·
[varnost ključev Maps](https://developers.google.com/maps/api-security-best-practices) ·
[Custom Search](https://developers.google.com/custom-search/v1/overview) ·
[Vercel OIDC](https://vercel.com/docs/oidc/reference)
