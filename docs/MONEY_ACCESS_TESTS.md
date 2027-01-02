# Testi denarja, lastništva, dostopov in revizijske sledi

Korak 3 stabilizacije testov. Brez Stripa, produkcijske ali stagingove baze; vsi podatki so izmišljeni.

## Zaprto omrežje za vse procese

Zapora v `__tests__/safety/` velja samo za Jest. `scripts/isolated.sh <ukaz>` zapre omrežje v jedru sistema za ukaz in vse, kar ta zažene: Node, `curl`, `psql`, strežnike.

- Ukaz ima svoj omrežni prostor samo z lokalnim vmesnikom. Posrednik, ki zahtevam dodaja poverilnice, zanj ne obstaja.
- Okolje je prazno, brez ključev. Mapa `/run` s sistemskimi vtičnicami je prazna.
- Strežniki, zagnani znotraj, se vidijo med seboj, od zunaj niso dosegljivi in se končajo skupaj z ukazom.
- Pred vsakim zagonom se preveri, da pot navzven ne obstaja. Če izolacija ni mogoča, se ukaz ne zažene.

Potrebuje Linux in `root` ali `sudo`. `pnpm test:isolation` to dokaže z lokalnim posrednikom, ki mora biti od zunaj dosegljiv, od znotraj pa ne.

Testi, ki potrebujejo strežnik ali bazo, naj tečejo tako; `TEST_ALLOW_LOCAL_PORTS` zunaj izolacije ne nadomesti zaprtega omrežja.

## Kaj se preverja

| Ukaz | Obseg |
|---|---|
| `pnpm test:database` | Pravi Postgres 16, zgrajen iz vseh `supabase/migrations`. Plačila, spori, ponudbe, povpraševanja, sporočila, skrbniške vloge in sled: kdo vidi, kdo sme spremeniti, česa baza ne sprejme |
| `pnpm test:server` | Pravi strežnik Next.js: 18 zahtev brez prijave, s tuje strani, brez podpisa Stripe ali z napačnim ključem. Vsaka mora biti zavrnjena s točno določenim odgovorom |
| `__tests__/unit/money/` | Ponudbe samo v svojem imenu; znesek in provizija iz baze; paket sledi Stripu; izplačilni račun; 401 na vseh poteh agentov; vnos v sled za vsako spremembo plačila |

`__tests__/database/supabase.sql` nadomešča samo tisto, kar projekt Supabase ponudi pred prvo migracijo. Baza zato ni kopija produkcije: dokazuje pravila iz migracij, ne morebitnih ročnih sprememb.

## Kako vemo, da testi kaj najdejo

V kodi je bilo začasno odstranjenih 21 preverb (lastništvo, stanje povpraševanja, stanje naročnine, prehodi plačila, vnos v sled). Testi so odkrili vse. Enako velja za 9 namernih oslabitev pravil v bazi.

## Kar ostaja

- Starih testov, ki iščejo besedilo v izvorni kodi, nismo odstranili. Padajo naprej, tudi kadar isto pravilo zdaj preverja nov test.
- `should default to START if package unknown` ostaja padel: funkcija, ki računa provizijo plačila, neznanega paketa ne pozna.
- Pravi Stripe v testnem načinu, tudi spor pri banki (T1 v `docs/RELEASE_READINESS.md`), ni zajet.
