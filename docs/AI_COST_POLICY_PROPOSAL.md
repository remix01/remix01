# Predlog: finančni limiti in politika za admin in avtomatske AI klice

**Stanje: zneske in politiko je lastnik potrdil 30. 12. 2026 kot osnovo za Draft PR, tudi mesečno omejitev gostov.** Koda je v `docs/AI_BUDGETS.md` in je privzeto izklopljena. Dnevne omejitve paketov se ne spremenijo.

## 1. Dejanski stroški

Cene v USD na milijon žetonov, uradni cenik Anthropic, prebran 30. 12. 2026. Žetoni so iz produkcijske tabele `ai_usage_logs` (25 klicev, 22.–29. 12. 2026) in `ai_guest_budget` (19 klicev). **Vzorec je majhen**, zato so povprečja le orientacija.

| Model | Vhod / izhod | Klicev | Povp. žetonov (vhod / izhod) | Povp. strošek klica |
|---|---|---|---|---|
| Haiku 4.5 | 1 / 5 | 14 | 829 / 338 | 0,0025 |
| Sonnet 4.6 | 3 / 15 | 8 | 183 / 242 | 0,0042 |
| Sonnet 5.5 (Concierge, prijavljeni) | 2 / 10 | 3 | 1770 / 214 | 0,0057 |
| Haiku 5.5 (Concierge, gosti) | 0,10 / 0,50 | 19 | ni zapisano | 0,0003 |

Koda je za Haiku 4.5 računala 0,80 / 4,00 namesto 1 / 5, zato je bil ta strošek zapisan 20 % prenizko. Cena je popravljena; stare vrstice ostanejo. Popravljena skupna poraba prijavljenih je okoli 0,09 USD.

### Najvišji strošek enega vprašanja

| Pot | Kaj ga določa | Najvišji strošek |
|---|---|---|
| Concierge, gost | 2 poskusa, Haiku 5.5 | 0,006 (izmerjena rezervacija) |
| Concierge, prijavljen | isti zahtevek, Sonnet 5.5, 20-krat dražji | 0,13 |
| `executeAgent` | do 5 krogov po 2048 žetonov, Sonnet 4.6, ocena 4000 vhodnih na krog | 0,21 |
| Diagnoza slike | 4896 izhodnih žetonov, Sonnet 5.5, ocena 5000 vhodnih | 0,06 |
| `[agentType]`, ponudba, material | 800–900 izhodnih, Sonnet 4.6, ocena 3000 vhodnih | 0,02 |

Vhod pri klepetu raste z zgodovino pogovora in danes nima zgornje meje, zato so vrstice z oceno vhoda ocene, ne zagotovila.

### Kaj pomenijo obstoječe kvote

Vsaka vloga agenta ima svojo kvoto. Izračun za **eno** v celoti porabljeno vlogo:

| Paket | Klicev na dan | Povprečni strošek (0,0057) | Najslabši primer (0,21) |
|---|---|---|---|
| START | 20 | 0,11 | 4,20 |
| PRO | 200 | 1,14 (34 na mesec) | 42 |
| ELITE | 500 | 2,85 (86 na mesec) | 105 |
| Enterprise | brez limita | brez limita | brez limita |

PRO stane 29 EUR na mesec. Naročnik, ki bi vsak dan porabil le eno od štirih kvot, bi že ob povprečnem strošku stal približno toliko, kolikor plača.

## 2. Predlog finančnih limitov

Na uporabnika, vsi AI klici skupaj, dan UTC. Dnevna kvota sporočil velja še naprej; ustavi tisto, kar je doseženo prej.

| Kdo | Na dan (USD) | Na mesec (USD) | Zakaj |
|---|---|---|---|
| START | 0,50 | 3 | povprečnih 20 vprašanj stane 0,11; ostane prostor za rezervacijo 0,21 |
| PRO | 2,50 | 12 | približno 400 povprečnih vprašanj na dan |
| ELITE | 6,00 | 30 | približno 1000 povprečnih vprašanj na dan |
| Enterprise | 10,00 | po pogodbi | danes nima nobene meje |
| Gosti skupaj | 5,00 | 20 | dnevni že velja; mesečni samo z `enforce` |
| Admin in avtomatski klici skupaj | 2,00 | 20 | glej 3. poglavje |
| Vsi prijavljeni skupaj | 25,00 | 250 | zadnja varovalka; opozorilo pri 50 % |

Pred klicem se rezervira najvišji strošek in nato poravna z dejanskim, enako kot pri gostih. Izčrpan limit vrne 429, nepreverljiv 503. Izvedba je v `docs/AI_BUDGETS.md`. Limite je smiselno pregledati po 30 dneh prave porabe.

### Mesečna omejitev gostov (potrjena 30. 12. 2026)

Velja **20 USD na mesec** za vse goste skupaj, ob nespremenjenih 5 USD na dan.

- Samo z dnevno omejitvijo je najvišji mesečni strošek 5 × 31 = **155 USD**. Z mesečno je 20 USD.
- Povprečen odgovor gostu stane približno 0,0003 USD, torej 20 USD zadošča za približno 60.000 odgovorov.
- Dosedanja poraba: 19 odgovorov, 0,0064 USD (vsi 26. 12. 2026). Vzorec je majhen, zato je znesek smiselno pregledati po 30 dneh.
- Slaba stran: zloraba lahko v štirih dneh porabi ves mesec in gosti do prvega ostanejo brez odgovorov AI. Zato predlagam opozorilo pri 10 USD.
- Izvedba sešteje obstoječe vrstice `ai_guest_budget` v novi funkciji `reserve_guest_budget_monthly`. Nove evidence ni, funkcija `reserve_guest_budget` ostane nespremenjena.

Trenutno porabo pokaže: `select date_trunc('month', day), sum(cost_usd + reserved_usd) from ai_guest_budget group by 1;`

## 3. Politika za admin in avtomatske klice

Načela:

1. Nikoli ne porabljajo kvote uporabnika ali proračuna gostov. Ključ je `aiq:system:<opravilo>:<dan>`.
2. Opravilo brez vrstice v spodnji tabeli je zavrnjeno.
3. Admin dobi 503, če limita ni mogoče preveriti, in 429, ko je porabljen. Avtomatsko opravilo klic preskoči, zapiše razlog in poskusi ob naslednjem rednem zagonu, brez takojšnjega ponavljanja.
4. Nejasen izid šteje kot porabljen klic.
5. Vsak klic se zapiše z imenom opravila, modelom in stroškom.

| Klicatelj | Sproži | Danes | Predlagani limit na dan | Najvišji strošek na dan (USD) |
|---|---|---|---|---|
| `admin-briefing`, `seo-insights`, `disputes/ai-analysis` | admin | z vklopljenim flagom 50 na pot in admina | 50, brez spremembe | v skupnih 2,00 |
| `seo-pages/generate` (Opus 4.8) | admin | brez | 20 na admina | 1,10 |
| `test-anthropic` | admin | brez | 10 na admina | pod 0,01 |
| `admin/leads/auto-process` | admin | velikost serije določi zahtevek, brez zgornje meje | največ 100 ocen skupaj | 0,04 |
| `cron/leads-auto-process` | cron, enkrat na dan | 50 na zagon, največ 100 | 100 ocen | 0,04 |
| `cron/backfill-embeddings` | cron, enkrat na dan | 10 zapisov na zagon | 10, brez spremembe | zanemarljivo |
| `lib/jobs/workers/agent*` | čakalna vrsta, trenutno nihče | brez | 0 do posebne odobritve | 0 |

Trenutno v produkciji ne čaka nobena ocena mojstra, zato je strošek avtomatskih ocen danes 0.

## Odločitve lastnika

1. ~~Potrditev zneskov v 2. poglavju.~~ Potrjeno 30. 12. 2026 kot osnova za Draft PR.
2. ~~Potrditev politike v 3. poglavju.~~ Potrjeno 30. 12. 2026: ločene kvote in skupaj 20 USD na mesec.
3. ~~Mesečna omejitev gostov.~~ Potrjeno 30. 12. 2026: 20 USD na mesec.
4. Produkcijska aktivacija (`measure`, pozneje `enforce`) po rezultatih s staginga.
5. Ali naj se kvota gostov trajno šteje v bazi (migracija) ali zadošča skupnih 5 USD na dan.
