# AI kvote

`AI_QUOTA_GUARD_ENABLED=true` vklopi strogo štetje plačljivih AI klicev. Privzeto je izklopljeno in vse deluje kot prej.

## Kaj velja, ko je vklopljeno

- O kvoti odloči en Lua skript v Redisu (`lib/rate-limit/ai-quota.ts`), ki hkrati preveri in prišteje. Vzporedni zahtevki limita ne morejo preseči.
- Brez odgovora Redisa ali baze ni AI klica: **503**. Izčrpana kvota: **429**. Nadomestnega štetja v pomnilniku ni.
- Vsak zahtevek ima svoj ID. Če Redis odjemalec ukaz ponovi, se zahtevek ne šteje dvakrat. Isti ID si delita tudi Claude in rezervni ponudnik.
- Mesto se sprosti le, če je ponudnik klic zanesljivo zavrnil, preden ga je izvedel (400, 401, 403, 404, 413, 422), ali če je bil odgovor shranjen od prej. Timeout, prekinjena povezava in napaka 5xx mesta ne sprostijo. Prav tako ne zavrnitev po iskanju RAG, ker je vektor že plačan.
- Ključi vsebujejo samo UUID uporabnika ali HMAC naslova IP.
- En zahtevek se v `profiles.ai_messages_used_today` šteje enkrat. Pri izklopljenem flagu se na poteh `/api/agent/*` šteje dvakrat: prišteje ga pot in še sprožilec `trg_ai_usage_increment`.

## Limiti

Vsi limiti in okna so obstoječi, razen vrstice »novo«.

| Kvota | Okno | Limit | Ključ |
|---|---|---|---|
| Agent prek `executeAgent` in slikovna analiza | dan UTC | `AGENT_DAILY_LIMITS` po paketu | `aiq:agent:…` |
| Sporočila `/api/agent/chat`, `[agentType]`, ponudba, material, poročilo | 24 h od `ai_messages_reset_at` | po paketu in agentu | `aiq:messages:…` |
| Gost | dan UTC | 20 | `aiq:guest:…` |
| Vsi AI klici na minuto | drseča minuta | 100 prijavljen, 20 gost | `rl:ai-auth:…`, `rl:ai-guest:…` |
| `langchain`, `sandbox-chat`, `generate-offer` | drsečih 24 h | 50 na pot | `rl:ai-daily:…` |
| **Novo:** `task-description`, `offer-comparison`, `scheduling` in tri admin poti (prej brez dnevnega limita) | drsečih 24 h | 50 na pot | `rl:ai-daily:…` |

Baza ostane trajni zapis porabe. Redis jo ob vsaki zahtevi upošteva kot spodnjo mejo, zato izguba podatkov v Redisu ne vrne porabljene kvote.

## Proračun gostov

Skupnih 5 USD na dan (UTC) vodi samo baza: `reserve_guest_budget` pred klicem rezervira najvišji možni strošek obeh poskusov, `settle_guest_budget` ga nadomesti z dejanskim. Ob nejasnem izidu se šteje polni strošek poskusa. Redis tega proračuna ne podvaja.

## Česa varovalka ne zajema

Ti klici niso vezani na zahtevek uporabnika in nimajo določenega limita. Seznam preverja `quota-guard.test.ts`.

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

`scripts/verify-ai-quota.ts` sproži 100 vzporednih zahtev iz 5 procesov, prekinja povezave in izčrpa proračun. Deluje samo proti `localhost`.
