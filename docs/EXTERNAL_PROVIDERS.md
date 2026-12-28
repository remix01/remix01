# Zunanji izvajalci

Kadar iskanje najde manj kot 3 ustrezne partnerje, se pod njimi v ločeni skupini prikaže do 5 podjetij iz
javnega registra. Privzeto izklopljeno. Obstoječega iskanja (`smartMatchingAgent.ts`) ne spreminja.

## Vir

| | |
|---|---|
| Storitev | [AJPES `restHVD_PRS`](https://www.ajpes.si/Doc/AJPES/Za_razvijalce/restHVD_PRS_Opis_servisa_za_razvijalce.pdf), metoda `POST /csv` (28. 12. 2026: ZIP 8 MB, 102.994 vrstic, prevzem do 75 s) |
| Licenca | [CC BY 4.0](https://www.ajpes.si/Registri/Poslovni_register/Ponovna_uporaba), brezplačno; navedba vira in licence je na vsaki kartici |
| Vsebina | kapitalske družbe; **samostojnih podjetnikov ni** |
| Dostop | brezplačen API-ključ (metoda `register`) za registriranega uporabnika portala AJPES |

Pregledano in neuporabljeno:
- `restPrsInfo` (naslednik `wsPrsInfo`): potrebni sta naročilnica in nadomestilo; AJPES navaja, da ni namenjen množičnemu prevzemu.
- SFTP: vsebuje tudi s. p., a zahteva naročilnico in nadomestilo.
- OPSI (`podatki.gov.si`): ob pripravi ni bil dosegljiv, zato licenca in oblika nista preverjeni.
- `ajpes.si/api/prs/enota`, ki ga kliče `lib/mcp/ajpes.ts`: v uradnih navodilih ga ni. Tu ni uporabljen.

## Delovanje

1. Opravilo `external-providers-sync` (nedelja, 2.20 UTC) prevzame datoteko in jo zapiše v `external_providers`.
2. `GET /api/v1/external-providers?categoryId=&city=` prešteje partnerje z istimi pravili kot matcher in po potrebi
   doda podjetja iz **naše baze**. Iskanje registra nikoli ne kliče.
3. Prikaz: `/iskanje` in `/mojstri` (ko sta izbrana kategorija in kraj) ter podrobnosti strankinega povpraševanja.

| Zahteva | Rešitev |
|---|---|
| Dvojniki | enolična matična številka; izločena so podjetja z isto matično številko ali nazivom kot kateri koli obrtnik v bazi, tudi nepreverjen |
| Kategorija | glavna dejavnost po SKD 2025 (`skd.ts`); dvoumne dejavnosti so izpuščene |
| Lokacija | središče kraja, največ 25 km; neznan kraj se ne prikaže |
| Neaktivni | izbrisani (v datoteki jih ni), z oznako »ne posluje«, v stečaju ali likvidaciji, izginuli iz registra in nepotrjeni več kot 45 dni se ne prikažejo |
| Zasebnost | shranijo se samo naziv, oblika, SKD in kraj; brez naslova, davčne številke, oseb in kontaktov |
| Brez pravic | brez povezave z `auth.users`, `profiles` ali `obrtnik_profiles`; statusa `verified` baza ne sprejme; tabeli bere samo strežnik |
| Stroški in ponovitve | največ 3 zagoni na dan, do 2 poskusa na zagon; isti dan se datoteka ne prevzame znova |
| Napake | zapis v `external_provider_sync_runs` in dnevniku; celotna izdaja se zapiše v eni transakciji (`apply_external_provider_edition`), zato zavrnjena ali prekinjena izdaja ne spremeni ničesar |

QStash in outbox nista potrebna: ob iskanju ne nastane opravilo, tedenski prevzem pa ščitita `withCronGuard` in enolični indeks.

## Vklop

1. Na portalu AJPES pridobite API-ključ in ga vpišite kot `AJPES_HVD_API_KEY`.
2. Uvedite `supabase/migrations_after_release/20261228120000_external_providers.sql`.
3. Nastavite `EXTERNAL_PROVIDERS_SYNC_ENABLED=true`, sprožite opravilo in preverite `external_provider_sync_runs`.
   Imena stolpcev so preverjena na pravi datoteki z dne 28. 12. 2026; dokument »Strukture podatkov« navaja druga.
   Če jih AJPES spremeni, se prevzem ustavi z `the file has no column …; it has …`, ki navede dejanske stolpce; popravite `COLUMNS` v `ajpes.ts`.
4. Preglejte vzorec zapisov, nato nastavite `EXTERNAL_PROVIDERS_ENABLED=true`.

## Povrnitev

1. `EXTERNAL_PROVIDERS_ENABLED=false` skrije skupino, `EXTERNAL_PROVIDERS_SYNC_ENABLED=false` ustavi prevzem. Oboje velja po novi objavi.
2. Koda: `git revert <commit iz PR-ja>`. Od AI Concierge je neodvisna.
3. Tabel in podatkov **ne brišite**. Brez kode jih nihče ne bere; v njih so tudi ugovori podjetij (`suppressed_at`).

Ugovor podjetja: `UPDATE external_providers SET suppressed_at = now() WHERE registration_number = '…';` Prevzem tega ne razveljavi.
