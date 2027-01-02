# Načrt dokončanja AI arhitekture LiftGO

Stanje: 2. 1. 2027. **Faza 1 je odobrena in pripravljena kot osnutka PR-jev #884 (B) in #885 (C). #874 in #875 sta usklajena z `main`.** Nič od tega ni združeno ali vklopljeno. Faze 3–6 so načrt in čakajo na odobritev.
Podlaga: [`docs/AI_GAP_ANALYSIS.md`](docs/AI_GAP_ANALYSIS.md) (oznake G1–G18) in [`docs/AI_VERIFICATION_REPORT.md`](docs/AI_VERIFICATION_REPORT.md).

## Načela

1. **En orkestrator:** `lib/ai/orchestrator.ts`. Druge plasti se priklopijo nanj ali ostanejo izklopljene.
2. **En register orodij** za ime, pravico, shemo in izvedbo. Nesklad G1/G2 potem ni več mogoč.
3. **Ne podvajamo odprtih PR-jev:** proračuni so v #874, usmerjevalnik ponudnikov v #875.
4. Vsaka nova zmogljivost ima zastavico; vklopi jo samo `=== 'true'`.
5. Model predlaga, strežnik odloča. Plačila in escrow ostanejo zunaj dosega modela.
6. Migracije, ki morajo počakati, gredo v `supabase/migrations_after_release/`, ker merge v `main` mapo `migrations/` samodejno izvede na produkciji.

## Faze

| Faza | Vsebina | Vrzeli | Zastavica (privzeto `false`) | Tveganje |
|---|---|---|---|---|
| 1 | Popravki in varne privzete vrednosti | G1, G3, G4, G13 | `AI_LANGCHAIN_ENABLED`, `AI_RAG_ENABLED`, `AI_SEMANTIC_CACHE_ENABLED`; `AI_SANDBOX_ENABLED` dobi privzeto `false` | nizko |
| 2 | Stroški in ponudniki (#874, #875) | G10, G14, G15 | `AI_BUDGET_MODE=off`, `LLM_ROUTER_ENABLED` | srednje |
| 3 | Revizijska sled in enoten register orodij | G2, G8, G11, G12 | `AI_TOOL_AUDIT_ENABLED`, `AI_TOOL_ROUTER_ENABLED` | srednje |
| 4 | Človeška odobritev (HITL) | G9 | `AI_HITL_ENABLED` | visoko |
| 5 | RAG na pravih podatkih | G5, G6, G7 | `AI_RAG_ENABLED` iz faze 1 | srednje |
| 6 | Vzorci in čiščenje dokumentov | G16, G17 | `AI_PATTERNS_ENABLED` | nizko |

Vrstni red je namenski: najprej napake in denar, nato sled, šele potem orodja, ki pišejo. Faza 4 zahteva fazo 3.

### Faza 1: popravki in varne privzete vrednosti

- `agent.match` v register pravic in v sheme, s strogim lastništvom na `povprasevanja`. Pot uporablja skupni Smart Matching in samo bere.
- Peskovnik, `langchain`, RAG in semantični predpomnilnik samo z zastavico; cron za vektorje brez `AI_RAG_ENABLED` ne naredi ničesar. Javni `GET /api/ai/langchain` ne razkriva več nastavitev.
- `formatRAGContextForPrompt` očisti tudi naslove in opise.
- Besedilo brskalnika gre iz sistemskih navodil v uporabniško sporočilo, z omejitvijo dolžine.

**Sprejemna merila:** lastnik povpraševanja dobi predloge, tuj uporabnik 403, neprijavljen 401; brez zastavic peskovnik in `langchain` vrneta 503 in ne kličeta ponudnika; oblika obstoječih odgovorov je enaka.
**Testi:** G1 in G4 v `architecture-gaps.test.ts` postaneta navadna; testi poti za 200/401/403/503.
**Tveganje:** če kdo peskovnik, `langchain` ali RAG danes uporablja, ga izklop ustavi.
**Popravek prve različice načrta:** ta je trdila, da G1 zažene plačljivo AI ujemanje. To ne drži. `/api/agent/match` ne kliče LLM, zato ne porablja kvote in nima zapisa v `ai_usage_logs`.
**Povrnitev:** revert; za peskovnik zadošča `AI_SANDBOX_ENABLED=true`.

### Faza 2: stroški in ponudniki

- Merge #874 z `off`, nato na produkciji najmanj 14 dni `measure`. Pred `enforce` popraviti previsoko rezervacijo ob napaki 500 (opisana v PR-ju in v `docs/AI_BUDGETS.md`).
- Merge #875, izklopljen. Ostane edini splošni preklop; `LLM_POOL_ENABLED` se ne vklaplja posebej.
- Imena modelov samo v `lib/ai/models.ts`.

**Sprejemna merila:** nobena pot z LLM ni brez zapisa stroška (#874 ima za to test); 100 hkratnih zahtev ne preseže meje; ob izpadu Clauda odgovori OpenAI in kvota se porabi enkrat.
**Testi:** `scripts/verify-ai-budget.ts`; pravi Claude in OpenAI na stagingu; primerjava najmanj 20 slovenskih odgovorov.
**Tveganje:** `enforce` bi lahko prezgodaj zavrnil uporabnike; menjava modela spremeni ton odgovorov.
**Povrnitev:** `AI_BUDGET_MODE=off`, `LLM_ROUTER_ENABLED=false` in nova objava. Tabele ostanejo.

### Faza 3: sled in enoten register orodij

**Vrstni red:** najprej sled (PR D) in zeleni varnostni testi (#885), šele nato register (PR E). G2, G11 in G12 gredo v isti PR, ker sam popravek imen (G2) odpre luknji G11 in G12.

- Vsak klic orodja se zapiše **pred izvedbo in po njej** v `agent_logs`: kdo, orodje, izid, trajanje, ID zahteve. Brez osebnih podatkov. Zapis je del zahteve, ne časovnika. Če zapis pred pisalnim orodjem ne uspe, se orodje ne izvede.
- Register iz `lib/agent/permissions` postane edini vir. En zapis na orodje vsebuje kanonično ime, shemo, vloge, lastništvo, vrsto (`read` ali `write`) in izvedbo. Stara imena (`createInquiry` …) se odstranijo, ne preslikajo.

| Orodje | Vrsta | Kdo | Lastništvo | Zamenja |
|---|---|---|---|---|
| `craftsmen.search` | branje | vsi | ni zasebno | `find_matching_obrtniki` |
| `agent.match` | branje | stranka | `povprasevanja.narocnik_id` | je v #884 |
| `inquiry.get` | branje | stranka, mojster z dostopom | `getRequestAccess` | `get_task_details` |
| `offer.list` | branje | stranka | prek povpraševanja | – |
| `inquiry.create` | pisanje | stranka | ustvarjalec | `createInquiry` |
| `offer.create` | pisanje, **samo osnutek z odobritvijo** | mojster | `ponudbe.obrtnik_id` | `submitOffer` |
| `offer.accept` | pisanje, **samo z odobritvijo** | stranka | prek povpraševanja; izvede RPC `accept_ponudba` | `acceptOffer` |

- Pisalna orodja so do faze 4 v registru, a vedno zavrnjena.
- Stripe, escrow, vračila in izplačila **niso v registru**. Obstoječe zavrnitve ostanejo.
- Lastništvo se preverja na `povprasevanja` in `ponudbe`; izjema za `partner` se odstrani; manjkajoč ID pomeni zavrnitev. To mora biti v **istem PR-ju** kot popravek imen, sicer G2 odpre G11.
- `quote-generator`, `materials` in lastništvo ponudb so izločeni v #886; PR E jih ne ponavlja.

**Sprejemna merila:** test prekriža vsa orodja in vloge; tuj `partner` ne vidi ponudbe; 50 navadnih slovenskih opisov je sprejetih, znani napadi so zavrnjeni; vsak klic ima zapis.
**Testi:** G2 postane navaden; testi lastništva na lokalni bazi z dvema strankama in dvema obrtnikoma.
**Tveganje:** pravice. Obvezen je varnostni pregled.
**Povrnitev:** `AI_TOOL_ROUTER_ENABLED=false`; bralna orodja orkestratorja so od njega neodvisna.

### Faza 4: človeška odobritev

- `hitl_approvals` dobi rok veljavnosti, prstni odtis parametrov in enkratno izvedbo. Čakanja v procesu ni: zahteva se zapiše, izvedba sledi po odobritvi.
- Poti `/api/v1/ai/approvals` (seznam, odobri, zavrni) in preprost pogled za odobritelja.
- Prva in edina uporaba: `offer.create`. Ponudbo odda šele obrtnikov klik.

**Sprejemna merila:** brez odobritve ni zapisa; potekla, dvakrat potrjena ali spremenjena zahteva se ne izvede; odobri lahko samo določena oseba.
**Testi:** dve hkratni odobritvi, potek, sprememba parametrov, tuj uporabnik.
**Tveganje:** dvojna izvedba; zato ena atomska sprememba stanja v bazi.
**Povrnitev:** `AI_HITL_ENABLED=false`; odprte zahteve potečejo brez učinka.

### Faza 5: RAG

**Odloženo** za zasebna povpraševanja. Javno iskanje mojstrov ni del te faze in ne čaka nanjo: [`docs/PUBLIC_CRAFTSMEN_SERVICE_PLAN.md`](docs/PUBLIC_CRAFTSMEN_SERVICE_PLAN.md). Osem povpraševanj ne omogoča koristnega iskanja podobnih. Začeti pri približno 200 povpraševanjih ali 100 obrtnikih z opisom.

- En ponudnik in model; stolpca `embedding_model` in `embedding_source_hash`. Vektor za `povprasevanja` brez naslova in kontakta.
- Iskanje vrne samo lastna povpraševanja uporabnika (v #885 že velja). Podatki drugih strank le kot anonimizirani povzetki (kategorija, obseg, cena), nikoli kot besedilo.
- Semantični predpomnilnik: nova migracija samo za splošna vprašanja, ločeno po uporabniku, ali trajna opustitev.

**Sprejemna merila:** na 50 ročno ocenjenih vprašanjih je prava zadetka vsaj v 80 % med prvimi petimi; v navodilih modela ni osebnih podatkov; en vektor na vprašanje.
**Testi:** G4; test mešanja modelov; poizvedba kot `anon` in tuj uporabnik.
**Tveganje:** zasebnost; pred vklopom preveriti politiko zasebnosti.
**Povrnitev:** `AI_RAG_ENABLED=false`; stolpci ostanejo.

### Faza 6: vzorci in dokumenti

- Obdržati `sequential` in `parallel`, oba prek `executeAgent`. Priklopiti šele, ko obstaja konkretna funkcija.
- `dynamic-spawn` ostane izklopljen: pred rabo potrebuje kvoto, največ 3 agente in preverjen seznam.
- Nepovezano vodilo agentov in `super-agent` označiti kot zastarela; brisanje samo s posebno odobritvijo.
- Zastareli dokumenti dobijo opozorilo na vrhu; omejitve v `CLAUDE.md` se uskladijo s kodo.

**Sprejemna merila:** noben dokument ne trdi »production-ready« za kodo brez klicatelja; noben klic LLM ne gre mimo kvote.
**Povrnitev:** revert.

## Predlog PR-jev in commitov

**Priporočen vrstni red združevanja:** #886, #885, #884, #874, #875 (varnost pred novimi funkcijami). Združeni v tem vrstnem redu nimajo konfliktov; skupna različica je preizkušena (`docs/AI_VERIFICATION_REPORT.md`).

| PR | Commiti | Odvisen od |
|---|---|---|
| A (ta veja) | `docs(ai): načrt dokončanja, analiza vrzeli in poročilo` | – |
| P0 = **#886** | dostop mojstra do povpraševanj in lastništvo ponudb | – |
| B = **#884** | priporočila mojstrov za lastnika, samo branje | – |
| C = **#885** | napredne funkcije privzeto izklopljene, podatki ločeni od navodil, varnostni testi | – |
| #874, nato #875 (osnutka) | usklajena z `main` 2. 1. 2027; #875 temelji na #874 | – |
| D | `feat(ai): revizijska sled orodij` | C |
| E | `feat(ai): enoten register orodij in lastništvo` (G2, G11, G12 skupaj) | B, C, D |
| F | `feat(ai): odobritve z rokom in enkratno izvedbo`, migracija v `migrations_after_release/` | E |
| G | `feat(ai): RAG na povpraševanjih` | C, dovolj podatkov |
| H | `docs(ai): uskladitev dokumentov`; `chore(ai): oznake zastarele kode` | E |

## Preverjanje na stagingu

Za vsak PR: tipi, testi (ne več kot 63 znanih padcev), objava na `staging`, izmišljeni podatki, pravi ponudniki z najvišjim stroškom 1 USD na krog. Potem zastavica nazaj na `false` in vrstica v poročilu. Vklop na produkciji je vedno posebna odobritev.

## Splošen načrt povrnitve

1. **Zastavica:** vrednost na `false` in nova objava.
2. **Objava:** v Vercelu povrnitev na prejšnjo produkcijsko objavo. Zastavice iz okolja se ne povrnejo same.
3. **Koda:** `git revert` posameznega PR-ja v obratnem vrstnem redu (F, E, D).
4. **Baza:** spremembe samo dodajajo; tabel, stolpcev in migracij ne brišemo.
5. **Ustavitev takoj, če:** napake AI poti presežejo 5 % v 15 minutah, pride do dostopa do tujih podatkov, pisalno orodje nima zapisa v sledi ali poraba preseže 90 % dnevne meje.

## Odločitve lastnika

Ločene odobritve in postopek: [`docs/AI_RELEASE_APPROVAL.md`](docs/AI_RELEASE_APPROVAL.md).

1. Združitev #886, #885 in #884, ena naenkrat. Z #885 se RAG, `langchain` in peskovnik na produkciji izklopijo.
2. Združitev #874 in #875, oba izklopljena. Migraciji #874 v `migrations_after_release/` se ne izvedeta sami.
3. `AI_BUDGET_MODE=measure` na produkciji, ločeno od združitve. `enforce` šele po meritvi.
4. Začetek faze 3 (PR D).
