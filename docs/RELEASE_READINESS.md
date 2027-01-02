# Pripravljenost za objavo

Stanje 31. decembra 2026, `main` pri `ea4c293`. #871 in #872 sta združena; vklopljeno ni nič.

**PASS** = preverjeno v tem pregledu. **PASS (PR)** = izid je zapisan v opisu PR-ja in tu ni bil ponovljen. **NOT RUN** = ni preizkušeno.

»GO« pomeni varno za združitev z izklopljenimi zastavicami, ne za vklop v produkciji. Vsaka združitev potrebuje odobritev lastnika.

## Odločitvena tabela

| PR | Zadnji commit | Odvisnost | CI | Staging | Migracija | Flag | GO/NO-GO | Kaj potrebuje lastnik |
|---|---|---|---|---|---|---|---|---|
| #881 spori, idempotentnost, razveljavitve | glej PR | – | glej PR | NOT RUN; dogodki iz Stripe Sandboxa PASS | – | – | **GO** | V Stripu vključiti tri dogodke (spodaj) |
| #874 finančni limiti AI | `bc60159` | – | zelen | `off`, `measure`, `enforce` s pravim OpenAI PASS; pravi Claude in opozorila NOT RUN | dve v `migrations_after_release`, ob združitvi se ne izvedeta | `AI_BUDGET_MODE` ni nastavljen = `off` | **GO** z `off` | Pozneje odobriti `measure`, nato `enforce` |
| #880 politika zasebnosti | `c29284e` | po 1. 1. 2027 | zelen | ni potreben | – | – | **NO-GO do 1. 1. 2027**, nato GO | Potrditi besedilo. Pravnega pregleda ni bilo |
| #875 usmerjevalnik LLM | `67ae1ab` | po #874 | zelen | PASS na zadnji različici, pravi OpenAI; pravi Claude NOT RUN | – | `LLM_ROUTER_ENABLED` izklopljen | **GO** po #874 in #880 | Pozneje odobriti vklop |
| #877 geolokacija | `f48af9c` | – | zelen | pravi Google **FAIL** (PR): `REQUEST_DENIED`; oddaja ob izpadu PASS (PR) | – | – | **GO** za kodo; iskanje neznanih krajev ne deluje do popravka ključa | V Google Cloud ključu dovoliti Geocoding API |
| #870 izbris računa in dostava obvestil | `e917bd4` | pred #869 in #862 | zelen | izbris PASS (PR); prava dostava e-pošte NOT RUN | `20261231100000`, `20261231110000`, **se izvedeta ob združitvi** | `INQUIRY_EXPIRY_NOTICES_ENABLED`, `RETENTION_DELETE_ENABLED` ostaneta izklopljena | **GO** po odobritvi migracij | Odobriti migraciji |
| #869 javni telefon | `5a15815` | po #870 | zelen | PASS (PR) | `20261231120000`, **ob združitvi** | – | **GO** po odobritvi migracije | Odobriti migracijo in besedilo izbire |
| #862 zasebni certifikati | `2c042cd` | po #880 in #869 | zelen | pravice shrambe PASS (PR) | `20261231130000`, **ob združitvi** | – | **NO-GO**, dokler nista znana datum objave in potrjeno besedilo | Potrditi besedilo in datum; odobriti migracijo |

»CI zelen« velja za obvezne preglede. Neobvezni »Vercel – liftgo-ai« je rdeč povsod, tudi na `main` (»Account is blocked«). To je ločena težava Vercelovega računa, ne kode.

## A. Že združeno in preverjeno

- **#871 Stripe Connect mojstra:** združen 31. 12. 2026 (`fad1224`), produkcija READY. PASS: `/api/health`, javne strani, poti Connect brez prijave 401, nepodpisan webhook 400, brez novih napak v dnevniku. NOT RUN: prava registracija mojstra pri Stripu. V Stripu preverite, da webhook prejema `account.updated` povezanih računov.
- **#872 plačilna stran naročnika:** združen 31. 12. 2026 (`ea4c293`), izklopljen. NOT RUN: kartica in 3-D Secure v brskalniku ter staging; oboje je pogoj za vklop. Prijavo GitGuardian 44510787 (testna vrednost) označite kot lažno.
- **#878 registracija mojstra:** kategorija, kraj in območje dela se zapišejo v profil. PASS (testi). Če zapis ne uspe, se račun odstrani.
- **#879 mizarstvo:** kategorija je v produkciji, izklopljena. Izklopljena ni v katalogu in nima strani; povpraševanje čaka skrbnika. Ko jo vklopite, postane samostojna izbira pri registraciji, kovinarstvo pa ostane ločeno. PASS (testi).
- **#864–#867, #868, #873, #876:** v `main`. Pri #868 je bila najdena napaka: rok za odpoved je začel teči že ob sprejemu e-pošte pri ponudniku. Popravek je v #870. V produkciji napaka nima učinka, dokler so obvestila izklopljena.

Znana vrzel: mojster, ki se registrira z Googlom, nima kategorije, kraja in območja, dokler jih sam ne vnese. Kontrolni seznam na nadzorni plošči ga na kategorijo in kraj ne opozori.

## B. Pripravljeno za združitev (zastavice izklopljene)

#881, #874, #875 (po #874 in #880), #877. Z odobritvijo migracij še #870 in #869.

## C. Blokirano

| Kaj | Zakaj | Kdo |
|---|---|---|
| #880 | Datum objave mora biti 1. 1. 2027 ali pozneje | lastnik |
| #862 | Zadnja različica politike in datum objave | lastnik |
| Geocoding (#877) | Ključ nima dovoljenega Geocoding API | lastnik, Google Cloud |
| Prava dostavljena in zavrnjena e-pošta na stagingu | Resend ima webhook samo za produkcijo | lastnik: webhook in skrivnost za staging |
| Preizkus s pravim Claudom | Staging ima samo nadomestni ključ | lastnik: ločen ključ Anthropic za staging z nizkim limitom |

## D. Aktivacija v produkciji

Nič ni pripravljeno za takojšen vklop. Pogoji:

| Funkcija | Pogoji |
|---|---|
| `AI_BUDGET_MODE=measure` | #874, migracija `20261230140000`, nastavljen `ADMIN_EMAIL`, odobritev. Nato najmanj 14 dni merjenja |
| `AI_BUDGET_MODE=enforce` | Pregled merjenja, migracija `20261230150000`, znižane previsoke rezervacije (`docs/AI_BUDGETS.md`), odobritev. Ob izpadu Clauda (napaka 500) se vprašanje pomočniku šteje kot 0,063 USD, čeprav odgovor OpenAI stane 0,0002 USD: uporabnik START bi lahko postavil 6 vprašanj na dan namesto 10 |
| `LLM_ROUTER_ENABLED` | #880 objavljen, #875 združen, merjenje stroškov teče, odobritev |
| `CUSTOMER_CHECKOUT_ENABLED`, `ESCROW_LIVE_PAYMENTS_ENABLED` | Na stagingu PASS: registracija mojstra pri Stripu, plačilo s 3-D Secure v brskalniku, spor obeh strani, vračilo in izplačilo z webhookom. Vključeni dogodki `transfer.reversed`, `refund.updated`, `refund.failed`, `charge.dispute.created`. **Rešeni bančni spori (spodaj, T1).** Odobritev |
| Obvestila o izteku in brisanje po rokih | #870 v produkciji, `RESEND_WEBHOOK_SECRET` nastavljen, preizkus dostavljene in zavrnjene e-pošte PASS, potrjena besedila, pregled števila zadetkov brez brisanja |
| Kategorija Mizarstvo | Vsaj en preverjen mizar. Vklop na `/admin/categories` |
| Smart Discovery AJPES (#860) | V produkciji manjka tabela `external_providers`. Migracija `20261228120000` mora dobiti novo, najvišjo številko. Ključ `AJPES_HVD_API_KEY` obstaja. Nato poskusno `EXTERNAL_PROVIDERS_SYNC_ENABLED`, pregled podatkov, šele potem `EXTERNAL_PROVIDERS_ENABLED` |

Vrednosti produkcijskih zastavic niso bile prebrane, preverjena so samo imena. Pred prvo združitvijo potrdite, da je `ESCROW_LIVE_PAYMENTS_ENABLED=false` in da `CUSTOMER_CHECKOUT_ENABLED` ni nastavljen.

### Odprte točke po #892

Zapisano 2. 1. 2027, `main` `4d171228`. Ugotovljeno iz kode; popravki še niso narejeni.

| # | Kaj | Posledica | Kdaj |
|---|---|---|---|
| **T1** | Bančni spor (`charge.dispute.*`) nima zapisa v `escrow_disputes` | Glej spodaj | **Pred `ESCROW_LIVE_PAYMENTS_ENABLED=true`** |
| T2 | Dva zavihka z istim pomočnikom AI: zadnji zapis pogovora prepiše prejšnjega (`persistConversation` v `app/api/agent/[agentType]/route.ts`) | Lahko se izgubi lasten odgovor ali vrne počiščena primerjava. Tuji podatki niso dosegljivi | Brez roka; rešitev je zapis sporočila z enim ukazom v bazi ali ena vrstica na povpraševanje |
| T3 | Podrobnosti in analiza spora ne omenita prilog (`sporocila.attachments`) | Skrbnik ali AI lahko spregleda fotografijo kot dokaz | Pred prvo uporabo analize pri resničnem sporu: pokazati število prilog in opozoriti, da jih AI ni videl |

**T1, kaj se zgodi danes:**

- **Pred izplačilom:** plačilo dobi stanje `disputed` in izplačilo se ustavi. Stran Spori ga pokaže brez razloga, z opozorilom, naj se pred odločitvijo preveri Stripe. Podrobnosti, analiza AI, seznam `/api/admin/disputes` in števci odprtih sporov ga ne vključijo.
- **Po izplačilu (`released`) ali med njim (`releasing`):** prehod v `disputed` ni dovoljen, zato se dogodek samo zapiše v dnevnik. Skrbnik obvestila ne dobi, denar pa je mojster že prejel.
- **Izid banke (`charge.dispute.closed`) se ne obdela.** Skrbnik ga mora poiskati v Stripu.

**Pogoj za vklop:** s Stripom v testnem načinu (kartica za spor) preveriti spor pred izplačilom, po njem in oba izida banke. V vseh primerih ga mora skrbnik videti z razlogom, denar se ne sme vrniti dvakrat.

## E. Stari PR-ji za morebitno zaprtje

| PR | Predlog |
|---|---|
| #828 | Zapreti. Zaslužek in potrjevanje plačil sta rešena v #864–#866 |
| #826, #827, #829 | Ne združiti: temeljijo na starem `main` in drug na drugem. Končana registracija pri Stripu izključenega mojstra ne vključi več (#829 rešeno). Tujih sporočil baza ne pokaže; ali se dva lastna pogovora o istem povpraševanju v pogledu ločita (#827), še ni preverjeno. Nato zapreti |
| #786, #787, #788, #801 | Verjetno zapreti: `main` že ima strežniški povratni klic za Google. Pred tem na hitro primerjati |
| #783, #810, #811, #817 | Niso del te objave. Lastnik odloči |

## Vrstni red

1. #881 (#871 in #872 sta že združena)
2. #874 (`off`)
3. #877
4. #870 → #869 (vsaka združitev izvede migracijo)
5. od 1. 1. 2027: #880 → #875 (izklopljen)
6. #862 z dejanskim datumom objave

Pravila `main` zahtevajo posodobljeno vejo, zato je treba po vsaki združitvi naslednjo vejo uskladiti in počakati na preglede. Številke migracij sledijo vrstnemu redu #870, #869, #862. Če ga spremenite, jih je treba prej popraviti.

## Postopna objava

Po vsaki združitvi: objava v stanju READY, `/api/health`, prijava, oddaja povpraševanja, Sentry 30 minut. Pri migracijah še zapis v ledgerju. Naslednja združitev šele nato. Vklopi so ločeni dogodki, po en naenkrat.

## Rollback

1. **Najprej zastavica.** Izklop in nova objava ustavita novo pot brez spremembe kode.
2. **Nato `git revert` ene same združitve** in objava. Ne vračajte celotne objave na različico pred `4fcf6c9`: s tem bi izgubili zaščite iz #864–#867 (plačila, predpomnjenje) in #873 (kvote).
3. **Migracij ne razveljavljajte.** Samo dodajajo; stara koda z njimi deluje. Po umiku #870 se obvestila zapišejo brez oznake sporočila, zato se nič ne prekliče.
4. **#881:** pred umikom na `/admin/disputes` preglejte plačila za ročni pregled. Umik vrne deljene shranjene odgovore, zato ga uporabite samo ob resni napaki.
5. **#862:** po umiku mora politika ostati točna za dejansko delovanje. Objavite novo različico, stare ne uporabite znova.

## Preizkusi

| Preizkus | Izid |
|---|---|
| Poskusna združitev vseh desetih PR-jev: TypeScript in produkcijska gradnja | PASS |
| Jest na tej združitvi | 1696 PASS, 63 FAIL. Imena padcev so ista kot na `main` |
| Escrow testi, vsaka veja | 70 PASS, 18 FAIL. Ista imena kot na `main` |
| Marketplace testi, vsaka veja | 18 PASS, 2 FAIL. Ista imena kot na `main` |
| ESLint spremenjenih datotek | Novih napak v preverjenih datotekah ni. Stare napake v `profil/page.tsx` in `client.tsx` ostajajo |
| Dostava obvestila in 7-dnevni rok, lokalni PostgreSQL | PASS |
| Migracija `20261230150000_ai_guest_monthly_budget` na stagingu: zapis v ledgerju, pravice, dnevni in mesečni limit gostov | PASS |
| Staging `67ae1ab` (#875 z vsem #874), nadomestni Claude odpove, odgovori pravi `gpt-6-luna`: `off` ne zapiše nič; `measure` klic čez limit označi in izvede; `enforce` ga zavrne z 429 brez klica | PASS |
| Isto, `enforce`: 5 hkratnih klicev, prostora za 2 → uspeta natanko 2; mesečni limit uporabnika in gostov 429 | PASS |
| Nedosegljiva baza (503) na stagingu | NOT RUN; lokalno PASS (PR) |
| Podpisi commitov, konflikti z `main`, odprti komentarji (devet starih PR-jev) | PASS |

Stari padajoči testi niso dokaz pravilnosti. Finančne in zasebnostne poti pokrivajo novi ciljni testi, med njimi `escrow-review`, `idempotency`, `inquiry-email-log`, `privacy-policy` in `budget-alerts`.

## Zasebnost

- **Dostop do tujih povpraševanj:** pravila v produkcijski bazi naročniku pokažejo samo njegova povpraševanja, osebni stolpci uporabniškim sejam niso na voljo. Prijavljen mojster vidi odprta povpraševanja brez osebnih stolpcev, tudi če še ni preverjen. To opisuje sedanje stanje in ne dokazuje, da v preteklosti ni bilo razkritja; dnevniki so nepopolni.
- **`POST /api/rezervacija`** nima prijave, a tudi ne deluje: tabela `rezervacije` ne obstaja. Predlog: odstraniti.
- **Slack:** ob sprejetem delu koda pošlje ime naročnika in mojstra. Politika Slacka ne omenja. Lastnik naj odloči: odstraniti imena ali dopolniti politiko pred #862.
- Prijava IP-RS in obvestila prizadetim niso bila poslana.

## Nepopolni profili mojstrov

Samo predlogi, nič ni vpisano. Od 18 profilov jih 11 nima kategorije, 9 nima kraja, nobeden nima vpisanega območja dela.

| Profil (začetek ID) | Preverjen | Predlog |
|---|---|---|
| `a4f7357b` | da | Prositi za kategorijo in kraj |
| `9758776d`, `8d78db8d` | da | Kategorijo določiti po njihovem opisu storitve in jo potrditi z mojstrom |
| `07ded77e`, `35fd580b`, `20c83a3a`, `fb67fbca`, `b740211e`, `89cb1fa0`, `318e8e7d` | da | Prositi za območje dela in opis |
| Ostalih 8 | ne | Pred preverjanjem zahtevati kategorijo, kraj in območje |

Znana omejitev geolokacije: »8000 Zürich« brez države se razume kot Novo mesto, ker ima ista številka pri nas pošto. Kraja ni mogoče ločiti od vasi z isto pošto brez celotnega seznama.
