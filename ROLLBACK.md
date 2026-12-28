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

Zadržana povpraševanja: `SELECT id, created_at FROM povprasevanja WHERE approval_state = 'pending';`

Prvotna koda je v commitu `8f1c402`, povezava z `/api/v1/concierge` pa v ločenem. Kasnejše spremembe gradijo na prvem, zato povrni samo drugega: `git log --oneline -- lib/concierge/structured-pool.ts`, nato `git revert <commit>`.

Baza (neobvezno, izbriše podatke; šele ko sta flaga za trace in odobritev izklopljena):

```sql
DROP TABLE IF EXISTS public.exploration_events;
ALTER TABLE public.povprasevanja DROP COLUMN IF EXISTS approval_state;
```
