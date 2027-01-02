# Finančni limiti AI

Zneski so v `lib/ai/budget.ts`, utemeljitev v `docs/AI_COST_POLICY_PROPOSAL.md`. Limiti dopolnjujejo dnevne kvote (`docs/AI_QUOTAS.md`): velja, kar je doseženo prej.

## Načini (`AI_BUDGET_MODE`)

| Način | Zapis | Nad limitom | Baza ne odgovori |
|---|---|---|---|
| `off` (privzeto) | ne | – | – |
| `measure` | da | klic steče, vrstica dobi oznako `over_limit` | klic steče, napaka gre v dnevnik |
| `enforce` | da | **429**, klica ni | **503**, klica ni |

Neznana vrednost pomeni `off`. Način ni odvisen od `AI_QUOTA_GUARD_ENABLED`.

## Kako deluje

1. Pred klicem se rezervira najvišji možni strošek: vhod v bajtih, `max_tokens` in vsi samodejni ponovni poskusi knjižnice.
2. `reserve_ai_budget` v eni transakciji zaklene vse vrstice klica (uporabnik in vsi uporabniki, dan in mesec; ali sistem in opravilo). Vzporedni klici zato limita ne morejo preseči.
3. Po odgovoru `settle_ai_budget` rezervacijo zamenja z dejanskim stroškom. Ponovljena poravnava nima učinka.
4. Če ponudnik klica zagotovo ni zaračunal, je strošek 0. Ponovne poskuse zato vodi `paidBy`, ne knjižnica: vsak poskus z nejasnim izidom (prekinjena povezava, napaka 5xx) se šteje z najvišjim možnim stroškom, tudi če naslednji uspe.

Paket prebere baza iz `profiles`, ne iz zahtevka. Dan in mesec sta po UTC. 

Gosti ostanejo samo v `ai_guest_budget`. Dnevnih 5 USD velja vedno, mesečnih 20 USD samo z `enforce` (`reserve_guest_budget_monthly`, svoja migracija). Pri merjenju mesečno porabo pokaže spodnja poizvedba, nihče ni zavrnjen.

## Kaj ni zajeto

- Vektorji za iskanje ob vprašanju prijavljenega (RAG, semantični predpomnilnik): približno 0,000002 USD na vprašanje.
- `lib/agents/code-change`, `lib/agents/orchestrator-agent`, `lib/ai/super-agent.ts` in `lib/ai/patterns/dynamic-spawn.ts`: ne kliče jih nobena pot. Test `budget.test.ts` ustavi vsak nov klic brez plačnika.
- `langchain` ne vrne števila žetonov, zato se zapiše ocena navzgor.

## Opozorila

Vsako uro (`/api/cron/metrics-push`) se preverijo skupni limiti: prijavljeni, sistem in gosti, dan in mesec. Štejejo tudi odprte rezervacije, ker štejejo za limit.

| Poraba | Kam |
|---|---|
| 50 % | `alert_log` in Slack |
| 90 %, 100 % | `alert_log`, Slack in e-pošta na `ADMIN_EMAIL` |

Vsak prag se v istem obdobju javi enkrat. Z `off` ni opozoril. Pred vklopom preverite, da je `ADMIN_EMAIL` nastavljen. O limitih posameznega uporabnika opozorila ni, ker ga ustavi njegov lastni limit.

## Previsoke rezervacije

Rezervacija namenoma računa najslabši primer: vsak bajt je en žeton, odgovor doseže `max_tokens`, porabijo se vsi trije poskusi knjižnice. Zato je lahko večkrat višja od stroška in bi pri `enforce` več hkratnih klicev zavrnilo uporabnika, ki limita dejansko ni porabil. Načrt, vsak korak šele po podatkih merjenja:

1. Po 14 dneh `measure` primerjajte `reserved_usd` in `cost_usd` po modelih (poizvedba spodaj) in preštejte klice z `over_limit`, pri katerih dejanska poraba limita ni presegla.
2. Znižajte `max_tokens` tam, kjer je 99. percentil izhoda daleč pod njim. To zniža rezervacijo brez vpliva na varnost.
3. Vsak ponovni poskus naj ima svojo rezervacijo (zdaj je ena za vse tri). Rezervacija se zniža na tretjino. Usmerjevalnik (#875) tako že dela.
4. Bajte zamenjajte z oceno žetonov samo, če je ta v vseh meritvah nad dejanskim številom.

Odprtih rezervacij ne sproščajte samodejno: ob nejasnem izidu je ponudnik klic morda zaračunal. Zapadejo s koncem dneva in meseca.

## Postopek

1. **Staging, merjenje:** uvedite obe migraciji (`20261230140000`, `20261230150000`), nastavite `AI_BUDGET_MODE=measure` samo v okolju `staging`.
2. **Produkcija, merjenje:** šele po odobritvi lastnika, vsaj 14 dni.
3. **`enforce`:** šele, ko so številke pregledane in lastnik to posebej potrdi.

Umik v vsakem koraku: `AI_BUDGET_MODE=off` in nova objava. Tabeli lahko ostaneta.

## Pregled merjenja

```sql
-- Poraba in koliko klicev bi bilo zavrnjenih
select scope, period, starts_on, calls, over_limit, cost_usd, reserved_usd
from ai_budget_periods order by starts_on desc, cost_usd desc;

-- Gosti po mesecih; limit je 20 USD
select date_trunc('month', day)::date as mesec, sum(calls), sum(cost_usd + reserved_usd)
from ai_guest_budget group by 1 order by 1 desc;

-- Kateri limit bi ustavil koliko klicev
select over_limit, count(*) from ai_budget_calls where over_limit is not null group by 1;

-- Koliko višja od stroška je rezervacija
select model, count(*), avg(reserved_usd), avg(cost_usd) from ai_budget_calls where cost_usd is not null group by 1;
```

## Preverjanje

`scripts/verify-ai-budget.ts` dokaže limite na lokalni bazi s 100 hkratnimi rezervacijami iz petih procesov. Klicev AI ne izvaja.
