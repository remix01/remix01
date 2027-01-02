# Odobritev za produkcijo: #886, #885, #884, #874, #875

Stanje: 2. 1. 2027, `main` `010767a2`. **Nič ni združeno, nobena migracija ni pognana, nobena produkcijska zastavica ni spremenjena.** Vsaka vrstica v razdelku 3 potrebuje svojo potrditev lastnika.

## 1. GO/NO-GO

| PR | Commit | Združitev | Vklop |
|---|---|---|---|
| #886 dostop mojstra in lastništvo ponudb | `13e4fd25` | **GO** | ni zastavice, velja takoj |
| #885 napredne funkcije izklopljene | `30e093a0` | **GO** | **NO-GO** za vse zastavice; RAG je blokiran |
| #884 priporočila mojstrov za lastnika | `89316070` | **GO** | ni zastavice, velja takoj |
| #874 proračuni | `6d930d1e` | **GO** z `AI_BUDGET_MODE=off`, po oznaki Ready | **NO-GO**, prej migraciji in `measure` |
| #875 usmerjevalnik | `203500cd` | **GO** z `LLM_ROUTER_ENABLED=false`, po oznaki Ready in združitvi #874 | **NO-GO**, prej pravi Claude |

Obvezna pregleda na `main` sta `Vercel – v0-liftgo-platform-concept` in `CodeQL`.

**Codex Security Review: NOT RUN.** Ukaz `@codex security review` sproži samo navaden Code Review, polje `security_review` ostane prazno na vseh petih PR-jih. Verjetno v nastavitvah Codexa ni vklopljen; vzrok ni potrjen.

## 2. Postopek za vsako združitev

Zaščita `main` zahteva, da je veja usklajena z `main`, zato gre vedno en PR naenkrat:

1. Lastnik potrdi združitev tega PR-ja.
2. Preveri, da se `main` ni premaknil in da so pregledi na zadnjem commitu uspešni.
3. Združitev sproži produkcijsko objavo. Počakaj na `READY` in preveri `/api/health`, prijavo, oddajo povpraševanja in dnevnik napak.
4. V naslednjo vejo združi novi `main`, ponovi tipe, Jest po imenih, build, obvezne preglede in Codex.
5. Šele nato naslednja potrditev.

**Posebnost #874 → #875.** Če se #874 združi s `squash`, ima #875 konflikte v šestih datotekah, ker vsebuje iste spremembe v drugih commitih. Zato:

1. #874 se pred združitvijo uskladi z `main`. Njegova vsebina je potem enaka vsebini `main` po združitvi.
2. V #875 se združi zadnji commit #874, nato novi `main` z `git merge -s ours`. Prej je treba z `git diff` potrditi, da sta #874 in `main` enaka.
3. Osnova #875 se prestavi na `main`.

Postopek je preizkušen: razlika #875 ostane do vrstice enaka.

### Simulacija vrstnega reda (`squash`)

Osnova `main`: 1654 testov, 63 znanih padcev. Znani padci niso dokaz varnosti.

| Po združitvi | Testi | Novi padci po imenih | Tipi | Build |
|---|---|---|---|---|
| #886 in #885 | 1806 | 0 | uspešno | uspešno |
| in #884 | 1835 | 0 | uspešno | ni pognan |
| in #874 | 1880 | 0 | uspešno | uspešno |
| in #875 | 1936 | 0 | uspešno | uspešno |

Zadnji commiti #874 in #875 na stagingu **niso** preizkušeni.

## 3. Ločene odobritve

| # | Odobritev | Kaj se spremeni na produkciji | Povrnitev |
|---|---|---|---|
| A1 | Združitev #886 | mojster vidi in ureja samo povpraševanja in ponudbe, do katerih ima pravico | prejšnja objava ali revert |
| A2 | Združitev #885 | **izklopijo se** RAG, `langchain`, izvajanje kode v peskovniku in semantični predpomnilnik | isto |
| A3 | Združitev #884 | `/api/agent/match` lastniku vrne priporočila namesto 403 | isto |
| A4 | Združitev #874, način `off` | proračun ne šteje in ne zavrača | isto |
| A5 | Združitev #875, `false` | vprašanja ostanejo na dosedanjih poteh | isto |
| B | Migraciji `20261230140000_ai_budgets` in `20261230150000_ai_guest_monthly_budget` | nove tabele in funkcije, dostop samo za strežnik | tabele ostanejo |
| C1 | `AI_BUDGET_MODE=measure`, po B | poraba se zapisuje, nihče ni zavrnjen | `off` in nova objava |
| C2 | `AI_BUDGET_MODE=enforce`, po zadostni meritvi | klici čez mejo so zavrnjeni | `off` in nova objava |
| D | `LLM_ROUTER_ENABLED=true`, po preizkusu s pravim Claudom | ob izpadu gre vprašanje k OpenAI | `false` in nova objava |
| E | RAG | **BLOKADA**, glej spodaj | – |

`AI_QUOTA_GUARD_ENABLED` ostane `true` v vseh korakih.

**Migraciji #874 se ob združitvi ne izvedeta sami.** Obe sta v `supabase/migrations_after_release/`, samodejno pa se izvaja samo `supabase/migrations/`. V produkcijski zgodovini migracij ju ni.

**Blokada RAG.** Iskanje najprej vzame najbližje vrstice vseh strank in šele nato obdrži lastne, zato lahko lastna povpraševanja izpadejo. Pred vklopom je potrebna migracija, ki lastnika filtrira že v iskanju v bazi. Zapisano tudi v `ENV_FLAGS.md` (#885).

## 4. Produkcijski dnevniki za #886 (samo branje)

**Ni znakov dejanskega nepooblaščenega dostopa.** Podatki so samo seštevki, brez osebnih podatkov.

- `/api/agent/quote-generator` in `/api/agent/materials`: 0 zahtev med 4. 12. 2026 in 2. 1. 2027.
- `agent_quote_drafts` in `agent_material_lists`: 0 vrstic, po statistiki tabel nikoli nobenega vnosa.
- V `ai_usage_logs` ni zapisov teh dveh agentov.

**Omejitve:** meritve Vercela segajo približno 30 dni nazaj, 149 starejših vrstic `ai_usage_logs` je bilo izbrisanih, iskanje po besedilu dnevnikov je poteklo, statistika tabel se lahko ponastavi. Popolne izključitve zato ni.
