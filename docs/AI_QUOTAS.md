# AI kvote

`AI_QUOTA_GUARD_ENABLED=true` vklopi strogo štetje plačljivih AI klicev. Privzeto je izklopljeno in vse deluje kot prej.

## Kaj velja, ko je vklopljeno

- O kvoti odloči en Lua skript v Redisu (`lib/rate-limit/ai-quota.ts`), ki hkrati preveri in prišteje. Vzporedni zahtevki limita ne morejo preseči.
- Brez odgovora Redisa ali baze ni AI klica: **503**. Izčrpana kvota: **429**. Nadomestnega štetja v pomnilniku ni.
- Vsak zahtevek ima svoj ID. Če Redis odjemalec ukaz ponovi, se zahtevek ne šteje dvakrat. Isti ID si delita tudi Claude in rezervni ponudnik.
- Mesto se sprosti le, če je ponudnik klic zanesljivo zavrnil, preden ga je izvedel (400, 401, 403, 404, 413, 422). Timeout, prekinjena povezava in napaka 5xx mesta ne sprostijo. Prav tako ne zavrnitev po iskanju RAG ali zadetek v semantičnem predpomnilniku, ker je vektor že plačan.
- Ključi vsebujejo samo UUID uporabnika ali HMAC naslova IP.

## Kaj velja vedno, tudi z izklopljenim flagom

- Eno vprašanje poveča `profiles.ai_messages_used_today` za ena. Prišteje ga samo sprožilec `trg_ai_usage_increment` ob vrstici v `ai_usage_logs`, ki se zapiše pred odgovorom. Prej so poti `/api/agent/*` prištele še same, zato je uporabnik dobil le približno polovico objavljenega limita. `agent/chat` je podvajal tudi skupne žetone in strošek; stari seštevki v profilih ostanejo previsoki.
- Redis ključi limiterjev ne vsebujejo naslovov IP in e-pošte, le HMAC.

## Limiti

Vsi limiti in okna so obstoječi, razen vrstice »novo«.

| Kvota | Okno | Limit | Ključ |
|---|---|---|---|
| Agent prek `executeAgent` in slikovna analiza | dan UTC | `AGENT_DAILY_LIMITS` po paketu | `aiq:agent:…` |
| Sporočila `/api/agent/chat`, `[agentType]`, ponudba, material, poročilo | 24 h od `ai_messages_reset_at`, najdlje do polnoči UTC (opravilo `reset-ai-quota`) | po paketu in agentu | `aiq:messages:…` |
| Gost | dan UTC | 20 | `aiq:guest:…` |
| Vsi AI klici na minuto | drseča minuta | 100 prijavljen, 20 gost | `rl:ai-auth:…`, `rl:ai-guest:…` |
| `langchain`, `sandbox-chat`, `generate-offer` | drsečih 24 h | 50 na pot | `rl:ai-daily:…` |
| **Novo:** `task-description`, `offer-comparison`, `scheduling` in tri admin poti (prej brez dnevnega limita) | drsečih 24 h | 50 na pot | `rl:ai-daily:…` |

Omejitev 50 zahtev na 24 ur za poti, ki je prej niso imele, je lastnik potrdil 30. 12. 2026.

Baza ostane trajni zapis porabe. Redis jo ob vsaki zahtevi upošteva kot spodnjo mejo, zato izguba podatkov v Redisu prijavljenemu ne vrne porabljene kvote.

**Izjema so gosti in limiti `rl:ai-daily`.** Njihovo število je samo v Redisu. Če Redis izgubi podatke, gost dobi novih 20 odgovorov, prijavljeni pa novih 50 na pot. Pri gostih škodo omeji skupni proračun, ki je v bazi in ostane porabljen. Trajno štetje gostov bi zahtevalo novo tabelo z zgoščenim naslovom obiskovalca, torej migracijo.

## Proračun gostov

Skupnih 5 USD na dan (UTC) vodi samo baza: `reserve_guest_budget` pred klicem rezervira najvišji možni strošek obeh poskusov, `settle_guest_budget` ga nadomesti z dejanskim. Ob nejasnem izidu se šteje polni strošek poskusa. Redis tega proračuna ne podvaja.

## Česa varovalka ne zajema

Ti klici niso vezani na zahtevek uporabnika in nimajo določenega limita. Predlog politike zanje in finančnih limitov je v `AI_COST_POLICY_PROPOSAL.md`. Seznam preverja `quota-guard.test.ts`.

| Datoteka | Kdo jo sproži |
|---|---|
| `lib/ai/lead-evaluator.ts` | cron in admin |
| `lib/ai/rag.ts` | cron za vektorje; ob vprašanju prijavljenega je del že štetega zahtevka |
| `lib/seo/ai-generator.ts`, `app/api/admin/test-anthropic` | admin |
| `lib/jobs/workers/agent*.ts` | čakalna vrsta; naloge trenutno ne ustvari nobena pot |
| `lib/agents/**`, `patterns/dynamic-spawn.ts`, `super-agent.ts` | trenutno jih ne kliče nobena API pot |

`lib/ai/providers.ts` in `structured-output.ts` sta spodnja plast, kvoto vzame klicatelj.

## Vklop

1. Okolje mora imeti svoj Redis (`KV_REST_API_URL`, `KV_REST_API_TOKEN`). Staging in produkcija ne smeta deliti baze. Brez Redisa vsi plačljivi AI klici vračajo 503.
2. Nastavite `AI_QUOTA_GUARD_ENABLED=true` in naredite nov deploy.
3. Izklop: `false` in nov deploy. Migracij ni.

## Preizkus na pravem Redisu

`scripts/verify-ai-quota.ts` sproži 100 vzporednih zahtev iz 5 procesov, prekinja povezave in izčrpa proračun. Supabase mora biti lokalen. Redis je lahko lokalen ali **ločena, prazna** baza Upstash; njen gostitelj mora biti ponovljen v `AI_QUOTA_VERIFY_REDIS_HOST`. Bazo s podatki, torej tudi produkcijsko, skript zavrne.
