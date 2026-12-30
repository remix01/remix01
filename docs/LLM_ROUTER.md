# Skupni usmerjevalnik LLM

`LLM_ROUTER_ENABLED=true` (privzeto `false`). Koda: `lib/llm/router.ts`, vstop: `paidBy()` v `lib/ai/budget.ts`.

Odgovarja Claude. Če odpove, gre **isto vprašanje enkrat** k OpenAI (`gpt-6-luna`, zamenljivo z `LLM_ROUTER_OPENAI_MODEL`). Odgovor ima vedno obliko sporočila Clauda, zato potem ni treba spreminjati.

## Kdaj se preklopi

| Izid pri Claudu | Kaj sledi |
|---|---|
| 5xx, 529, 429, 404 (ukinjen model), prekinjena povezava, iztek časa, prazen odgovor | OpenAI |
| 401, 403, zmanjkalo dobroimetja | OpenAI, Claude takoj na premor |
| 400, 413, 422 | napaka; zahtevek je napačen tudi za drugega |
| zavrnitev iz varnostnih razlogov | je odgovor; ne gre k drugemu ponudniku |
| zavrnitev kvote ali proračuna, uporabnik je odšel | konec, brez novega klica |

**Premor:** po treh zaporednih napakah je ponudnik 60 s zadnji na vrsti. Po premoru ga ena napaka vrne na premor, en odgovor pa izbriše vse. Stanje velja za en strežniški proces.

**Čas:** en poskus traja največ 30 s, v pomočniku (`lib/ai/orchestrator.ts`) 10 s. Knjižnica Clauda takrat sama ne ponavlja klica.

## Denar in kvote

- Mesto v dnevni kvoti se vzame enkrat, pred usmerjevalnikom. Vrne se samo, če noben poskus zagotovo ni bil zaračunan.
- Vsak poskus ima svojo rezervacijo v proračunu istega uporabnika in po svoji ceni. Nejasen izid jo obdrži.
- V `ai_usage_logs` je zapisan model, ki je odgovoril, in njegova cena.

## Kdo ga uporablja

- Prijavljeni na vseh poteh `/api/agent/*`, `/api/ai/*` prek pomočnika in `partner/generate-offer`.
- `/api/v1/concierge`: prijavljeni, prek obstoječega seznama ponudnikov (`lib/llm/pool.ts`), z istim modelom in istim premorom. `LLM_POOL_ENABLED` za to ni potreben. Preveri tudi obliko JSON.

**Ne uporabljajo ga:** gosti (rezervacija je vezana na en model), avtomatska in administratorska opravila, `chat()` in analiza slik v `lib/ai/providers.ts` (imata svoj preklop), `langchain` in peskovnik.
Zahtevki, ki jih OpenAI ne bi razumel enako (strežniška orodja Clauda, `output_config.format`, `stop_sequences`), ostanejo pri Claudu.
Brez `ANTHROPIC_API_KEY` usmerjevalnik ne pomaga: namenjen je izpadu, ne zamenjavi Clauda.

## Pred vklopom

1. Preizkus s pravim ključem OpenAI. Oblika zahtevka je preverjena samo proti lažnemu strežniku.
2. Primerjava slovenskih odgovorov obeh modelov, tudi z orodji in sliko.
3. Staging z `AI_BUDGET_MODE=measure`, nato posebna odobritev lastnika za produkcijo.

Umik: `LLM_ROUTER_ENABLED=false` in nova objava.
