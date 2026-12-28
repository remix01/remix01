# Rollback AI Concierge

Najhitreje: nastavi flag na `false` (ali ga izbriši) in znova deployaj.

| Faza | Izklop | Kaj ostane |
|---|---|---|
| 1 Trace | `CONCIERGE_TRACE_ENABLED=false` | zapisi v `exploration_events` |
| 2 Načrtovalec | `CONCIERGE_PLANNER_ENABLED=false` | nič; predpomnilnik ima ločen ključ |
| 2 Polje `_trace` | `CONCIERGE_TRACE_RESPONSE_ENABLED=false` | nič |
| 3 Dokazila | `CONCIERGE_EVIDENCE_ENABLED=false` | nič |
| 4 Odobritev | `CONCIERGE_APPROVAL_ENABLED=false` | povpraševanja s `pending`: mojstri zanje niso bili obveščeni in ne bodo samodejno |
| 5 LLM pool | `LLM_POOL_ENABLED=false` | nič |

## Kaj ugasne posamezen flag na `/api/v1/concierge` (pot widgeta)

Vsak flag ugasne samo svoj del; `CONCIERGE_TRACE_ENABLED=false` **ne** ugasne vseh treh.

| Flag na `false` | Ugasne | Ne ugasne |
|---|---|---|
| `CONCIERGE_TRACE_ENABLED` | zapisovanje vseh dogodkov, tudi dokazil (`match_found`), in `GET /api/concierge/trace/[requestId]` | branja že zapisanih dokazil; LLM poola |
| `CONCIERGE_EVIDENCE_ENABLED` | samo `GET /api/concierge/evidence/[requestId]` | zapisovanja dokazil, dokler je vklopljen TRACE; LLM poola |
| `LLM_POOL_ENABLED` | samo rezervne ponudnike LLM | sledi in dokazil |
| `CONCIERGE_PLANNER_ENABLED`, `CONCIERGE_TRACE_RESPONSE_ENABLED` | na tej poti nič, delujeta samo na `/api/ai/concierge` | |

Za popoln izklop nastavi na `false` prve tri. Koda teh faz ostane, vendar ne zapisuje, ne odpira endpointov in ne kliče drugih ponudnikov.

## Zadržana povpraševanja

`SELECT id, created_at FROM povprasevanja WHERE approval_state = 'pending';`

## Revert kode

Prvotna koda je v `8f1c402`; kasnejše spremembe gradijo nanjo, zato je ne povrni. Povezavo z `/api/v1/concierge` prinese en PR, ki je neodvisen od zunanjih izvajalcev. Po združitvi s squash zadošča:

```bash
git log --oneline -- lib/concierge/structured-pool.ts   # commit tega PR-ja
git revert <commit>
```

Preizkušeno 2026-12-28 v lokalni kopiji: povrnitev tega ali drugega PR-ja, v obeh vrstnih redih, druge kode ne spremeni.

## Migraciji

V `supabase/migrations_after_release/`, v produkciji nista aplicirani (preverjeno 2026-12-28):

- `20261225100000_exploration_events.sql`: pogoj za sled in dokazila
- `20261225100100_povprasevanja_approval_state.sql`: pogoj za odobritev

Ob povrnitvi **ne briši** tabele `exploration_events`, stolpca `approval_state` ali podatkov v njiju. Obstoječa koda ju brez vklopljenih flagov ne uporablja.
