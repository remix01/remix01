# AI Concierge: stanje nadgradnje

Stanje na dan 2026-12-23. Vsi flagi so privzeto `false`. Migraciji **nista aplicirani**.

| Faza | IMPLEMENTED | CONNECTED | TESTED | VERIFIED | Oznaka |
|---|---|---|---|---|---|
| 1 Trace | da | da | enote, SQL v lokalnem Postgresu, smoke | NE | |
| 2 Načrtovalec + delavci | da | da | enote z mock LLM; pravi LLM: NOT RUN | NE | |
| 3 Dokazila | da | da | enote, smoke | NE | |
| 4 Odobritev | da | delno | enote, SQL v lokalnem Postgresu | NE | DEMO ONLY |
| 5 LLM pool | da | da | enote z mock ponudniki; pravi ponudniki: NOT RUN | NE | |

VERIFIED pomeni preverjeno proti pravi bazi in pravim ponudnikom. To ni bilo narejeno.

## Dopolnitev 2026-12-28: povezava z `/api/v1/concierge`

Zgornja tabela je nastala za `/api/ai/concierge`. Widget od #831 privzeto kliče `/api/v1/concierge`, kjer flagi niso imeli učinka. Stanje na tej poti:

| Faza | Povezano z v1 | TESTED | VERIFIED |
|---|---|---|---|
| 1 Trace | da | enote; prava baza: NOT RUN | NE |
| 2 Načrtovalec + delavci | **ne, namenoma** | – | NE |
| 3 Dokazila | da | enote; prava baza: NOT RUN | NE |
| 4 Odobritev | ni odvisna od poti Concierge; še vedno DEMO ONLY | enote | NE |
| 5 LLM pool | da, samo prijavljeni | enote z mock ponudniki; pravi: NOT RUN | NE |

- **Načrtovalec:** v1 že v enem klicu izlušči kategorijo, kraj in nujnost ter mojstre poišče v bazi. Drugi klic LLM bi podvojil strošek in čas. Na v1 manjka le delitev opisa na več strok hkrati.
- **Dokazila:** `match_found` opisuje mojstre na kartici v istem vrstnem redu (kraj, nato ocena). `score` je informativen in vrstnega reda ne določa. `requestId` je že v `meta.request_id`, zato `CONCIERGE_TRACE_RESPONSE_ENABLED` tu ni potreben.
- **Pool:** gostje so izključeni, ker je njihov skupni proračun rezerviran po ceni znanega modela.
- **Zagnano:** 149 testov (`concierge`, `llm`) uspešnih; celoten jest: 26 datotek in 63 testov pade, po imenih enako kot na `32c7154~1` (seznam v `docs/TEST_BASELINE.md`); typecheck in `next build` uspešna. Smoke testa proti lokalni gradnji z izklopljenimi flagi: neznan ID vrne 404; z znanim ID: NOT RUN.
- **Migraciji** sta v `supabase/migrations_after_release/`, ker se vse iz `supabase/migrations/` ob združitvi v `main` samodejno izvede na produkciji. V produkciji nista aplicirani (preverjeno 2026-12-28).

## Kaj je bilo zagnano

- `pnpm typecheck`: brez napak.
- Novi testi: 35 od 35 uspešnih (`__tests__/unit/concierge`, `__tests__/unit/llm`).
- Celoten jest: 29 datotek in 66 testov je padlo že pred spremembami; isti padejo tudi po njih, novih padcev ni.
- Obe migraciji dvakrat zapored v začasnem Postgresu 16 (idempotentnost, RLS, CHECK). Shema `povprasevanja` je bila tam poenostavljena.
- `smoke-trace.sh` in `smoke-evidence.sh`: uspešno proti `next dev` z **nadomestnim** Supabase strežnikom. Proti pravi bazi, previewu in produkciji: NOT RUN.
- `next build`: uspešen.
- Prijavljen uporabnik v brskalniku: NOT RUN.

## Opombe po fazah

**1 Trace.** Dogodki: `description_received`, `category_detected`, `recommendation_generated`. Besedilo stranke se ne shranjuje, le dolžina, jezik in namen. Lastnik je v `payload.user_id`; sled prijavljenega vidi le on, sled gosta pa tisti, ki pozna naključni `requestId`. Zapis se počaka (največ 1,5 s), ker se delo po odgovoru na Vercelu lahko izgubi.

**2 Načrtovalec.** Danes Concierge ne priporoča konkretnih mojstrov, zato je to nova vsebina v istem polju `message`. Velja za prijavljene naročnike brez slike; gostje, obrtniki in slike gredo po obstoječi poti. Klic LLM gre prek `executeAgent`, zato se šteje v dnevno kvoto; ob padcu nazaj na agente se kvota porabi dvakrat. Iskanje uporablja obstoječi `listVerifiedObrtniki`. `smartMatchingAgent` ni primeren: zahteva shranjeno povpraševanje in ob praznem rezultatu pošlje obvestilo.

**3 Dokazila.** En `match_found` na mojstra. `distance` je vedno `null`, ker obstoječa poizvedba nima koordinat; `price` je urna postavka.

**4 Odobritev je DEMO ONLY. Ne vklapljaj v produkciji.** Zadrži push in e-pošto mojstrom v obeh potih oddaje (`/api/povprasevanje`, `/api/povprasevanje/public`). Manjka:
- Povpraševanje ostane `status='odprto'`, zato ga mojstri še vedno vidijo na seznamu. Potreben je popravek RLS in poizvedb.
- Ni koraka, ki bi po odobritvi poslal povpraševanje. Zadržano ostane zadržano.
- Naročnik kljub zadržanju dobi običajno potrditev, da je povpraševanje objavljeno.
- Obstoječi RLS stranki dovoli spreminjanje lastnega povpraševanja, torej tudi `approval_state`. Če odobrava admin, je to treba zapreti.
- `publish_offer` je označen kot občutljiv, vendar ni povezan; prav tako ne `/api/tasks`, cron opravila in AI orodja.

**5 LLM pool.** Odstopanje od navodil: `executeAgent` ostane prvi, pool prevzame ob njegovi napaki. Obratni vrstni red bi obšel naročniške pravice, dnevno kvoto, RAG in orodja. Pool ne prevzame pri zavrnjeni kvoti ali pravicah in pri slikah. Kadar `executeAgent` ni na voljo (npr. nastavljen je le Ollama), se pravice in kvota preverijo pred klicem poola. Odgovor iz poola nima RAG in orodij. Poraba se zapiše v `ai_usage_logs`.

## Najdeno, ni spremenjeno

Obstoječi Concierge shrani v predpomnilnik za 24 ur tudi odgovor »Agent trenutno ni na voljo.«, zato stranka po kratkem izpadu na isto vprašanje še en dan dobiva napako.
