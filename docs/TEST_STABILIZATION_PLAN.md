# Načrt stabilizacije testov

Stanje 2027-01-02, `main` `10ddcfb6` in PR #887 (`c97f5090`): **63 padlih testov v 16 datotekah in 7 datotek, ki se ne zaženejo.** Seznam po imenih je v `docs/TEST_BASELINE.md`. To je načrt, popravki še niso narejeni.

## Povzetek

- Pri nobenem od 63 padcev nisem našel dokazane napake v aplikaciji. Vzroki so nastavitve, manjkajoče okolje in testi, ki so zaostali za kodo. To **ni** dokaz, da napak ni: dokler testi ne delujejo, teh delov ne varujejo.
- Ko se 7 nezagnanih datotek zažene, se pokaže še **23 padcev**, ki danes niso vidni. Skupno je dela za 86 testov, zato bo število padcev začasno zraslo.
- Nobena avtomatika na GitHubu ne poganja Jesta. Tudi popravljeni testi ne varujejo združitev, dokler ne dodamo koraka 6.

## Najprej: dve nevarnosti

1. **Testa `leads.test.ts` in `state-machine.test.ts` pišeta in brišeta s servisnim ključem** v bazi, na katero kaže okolje. Kdor ju požene s produkcijskimi spremenljivkami, spreminja pravo bazo.
2. **Stripe testi lahko uporabijo pravi račun.** `__tests__/escrow/setup.ts` ustavi ključ `sk_live_`. V oblačnih sejah pa omrežni posrednik zahtevam do Stripa sam doda povezani ključ, ki ga ta preverba ne vidi.

Do popravka 1. koraka teh testov ne poganjajte s pravimi podatki za dostop. Tukaj so bili zagnani brez omrežja.

## Vzroki 63 padcev

| Skupina | Padci | Datoteke | Vzrok | Popravek |
|---|---|---|---|---|
| A. Potrebna sta baza ali strežnik | 35 | `state-machine.test.ts` 24, `leads.test.ts` 11 | Integracijska testa tečeta med testi enot, zato `fetch failed`. | Poganjata se ločeno, na lokalni bazi iz `supabase/migrations`. |
| B. Iskanje vzorcev v izvorni kodi | 13 | 8 datotek v `__tests__/contract` | Koda je bila prenovljena, test išče staro besedilo. | Zamenjati s testi obnašanja. |
| C. Zastarelo pričakovanje | 6 | stanje registracije 2, `jobProcessorRouting` 2, `envQstashValidation` 1, `emailFlow` 1 | Glej spodaj. | Popraviti pričakovanje ali testne podatke. |
| D. Nastavitev in lažna baza | 7 | `coreFlow` | 5 padcev povzroči `globals.crypto` v `jest.config.cjs`, 2 lažna baza brez seznama kategorij. | Odstraniti `globals.crypto`; dopolniti lažno bazo. |
| E. Nepopolna lažna baza | 2 | `dbQueryPerformance` | Lažna baza nima `.eq()`, zato test ničesar ne meri. | Preveriti indekse na lokalni bazi ali test preoblikovati. |

Skupina D je preverjena s poskusom: brez `globals.crypto` pade v `coreFlow` namesto 7 samo še 2.

### Skupina B: kaj zahteva koda danes

| Test | Padci | Ugotovitev | Nadomestni test |
|---|---|---|---|
| `offers-response-compat` | 2 | **Lastništvo se preverja**, samo drugače: ID mojstra mora biti enak prijavljenemu uporabniku. | Tuj `partner_id` ali `obrtnik_id` dobi 403 in ne zapiše ničesar. |
| `agent-response-shapes` | 2 | `video-diagnosis` prijavo preverja v `validateAIRequest`. | Vsaka pot brez prijave vrne 401, model ni klican. |
| `connect-account-lookup` | 2 | Test išče komentarja, ki ju ni več. | Povezava uporabi račun iz `obrtnik_profiles`, tujega zavrne. |
| `stripe-subscription-webhook-handlers` | 1 | `trialing` zdaj šteje kot aktivna naročnina, drugo stanje vrne START. | Tabela stanj naročnine in pričakovanih paketov. |
| `subscription-service-mapping` | 1 | Zapisa v obe tabeli ostajata. | Po dogodku imata obe tabeli isti paket. |
| `agent-access-policy` | 1 | Test išče staro omejitev `general_chat: 5`. | Dejanske omejitve iz strežnika; **vrednosti potrdite vi**. |
| `povprasevanje-compatibility` | 3 | Zapis polj je preurejen, odgovor ima dodatno polje `lead_status`. | Klic poti in preverjanje zapisanih polj ter odgovora. |
| `api-response-policy-guard` | 1 | 14 poti ne uporablja skupne oblike odgovora. | Popravek po poteh ali zapisana izjema z razlogom. |

### Skupina C: kaj je zastarelo

- **Stanje registracije:** testni podatki imajo stolpec `stripe_onboarded`. Koda pravilno bere `stripe_onboarding_complete`; stolpca `stripe_onboarded` v produkcijski bazi ni.
- **`jobProcessorRouting`:** test pričakuje, da opravilo `notify_dispute_resolved` še ni podprto. Zdaj je podprto in pošlje e-pošto.
- **QStash (2 testa):** aplikacija še vedno ustavi zagon brez ključev, spremenilo se je samo besedilo napake.

## Sedem nezagnanih datotek

Poskus z izmišljenimi testnimi vrednostmi in brez omrežja:

| Datoteka v `__tests__` | Zakaj se ne zažene | Po zagonu |
|---|---|---|
| `escrow/state.test.ts` | Manjka `.env.test`, `setup.ts` konča proces. | **Uspešna** |
| `escrow/webhookIdempotency.test.ts` | enako | **Uspešna** |
| `escrow/unit.test.ts` | enako | 4 padci: `calculateFee` ne obstaja več. Provizijo že preverja `unit/commission/calculator.test.ts`; manjkajoče primere je treba prenesti tja. |
| `escrow/stripe.integration.test.ts` | enako | 1 padec: potrebuje pravi testni Stripe. |
| `escrow/escrow.test.ts` | enako | 9 padcev: potrebuje zagnan strežnik in bazo. |
| `performance/agentLatency.test.ts` | Jest ne prebere paketa `uuid`. | 3 padci: lažni agent nima metode `handle`, meja 10 ms je odvisna od računalnika. |
| `integration/escrowFlow.test.ts` | enako | 6 padcev: testni podatki in agent se ne ujemajo več. |

## Vrstni red

Vsak korak je svoj PR. Nobenega testa ne preskočimo. Test odstranimo šele, ko isto pravilo preverja nov test.

| Korak | Vsebina | Dokaz | Padci po koraku* |
|---|---|---|---|
| **0. Izhodišče** | Zapisan seznam 63 imen kot datoteka in skripta, ki javi vsak nov padec ali izginul test. | Namerno pokvarjen test skripto ustavi. | 63 + 7 datotek |
| **1. Varnost testov** | Testi se ustavijo, če baza ni lokalna; omrežje je privzeto zaprto; Stripe samo z izrecnim testnim ključem. | Poskus s produkcijskim naslovom baze in klic Stripa se ustavita pred prvo zahtevo. | 63 + 7 datotek |
| **2. Nastavitve** | Odstranjen `globals.crypto`, berljiv `uuid`, izmišljene testne vrednosti v kodi namesto `.env.test`. | Vseh 7 datotek se zažene. | 81 |
| **3. Denar in pravice** | Testi obnašanja za ponudbe, Stripe Connect, naročnine, prijavo AI poti in provizijo; stanje registracije. | Vsak nov test pade, ko iz kode začasno odstranimo preverbo. | 67 |
| **4. Integracijski testi** | Ločen zagon na lokalni bazi: stanja escrow, kontakti, celoten potek escrow, indeksi. | Baza nastane iz migracij, po testu je prazna. | 14 |
| **5. Ostalo** | Preostali pogodbeni testi, opravila, QStash, `coreFlow`, odzivni čas. | Cel nabor trikrat zapored brez padca. | 0 |
| **6. Zapora pred združitvijo** | GitHub Actions: `tsc`, testi enot, integracijski testi; nato obvezno preverjanje na `main`. | Poskusni PR s pokvarjenim testom se ne da združiti. | 0 |

\* Ocena iz zgornjih tabel. Korak 2 odpravi 5 padcev in pokaže 23 skritih.

Korak 0 je mogoče takoj uporabiti v GitHub Actions. Tako noben nov PR ne poslabša stanja, še preden so popravljeni vsi stari testi.

## Kaj potrebuje vašo odločitev

1. **Omejitve AI po paketih:** katere vrednosti so pravilne. `CLAUDE.md` navaja 10 klicev na dan za START in 100 za PRO.
2. **Oblika odgovorov 14 poti:** predlagam zapisane izjeme, ker bi sprememba lahko pokvarila obstoječe odjemalce.
3. **Testni Stripe:** ali dovolite ločen testni ključ v GitHubu. Brez njega Stripe preverjamo samo z lažnimi odgovori.
4. **Obvezno preverjanje na `main`** (korak 6): spremeni pogoje za združevanje vseh PR-jev.

## Česa načrt ne trdi

- Da je escrow preverjen: `escrow.test.ts` in `escrowFlow.test.ts` še nista bila uspešno zagnana.
- Da bodo po popravku vsi testi uspešni brez sprememb aplikacije. Testi na pravi bazi lahko odkrijejo nove napake; te se popravijo ločeno.
