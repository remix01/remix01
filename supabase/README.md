# Shema baze

`migrations/` je edini vir resnice za shemo. Vsebuje natanko dvoje:

1. **Zgodovino produkcije** – datoteke do `20261224130400`, izvožene iz
   `supabase_migrations.schema_migrations`, z istimi verzijami in vsebino.
2. **Čakajoče migracije** – novejše datoteke, ki v produkciji še niso uvedene.

`rollback/` vsebuje skripte za povrnitev; zaženejo se samo ročno in z odobritvijo.

`migrations_legacy/` je arhiv starih datotek. Nekatere so bile v produkciji uvedene pod
drugo verzijo, nekatere ročno, nekatere nikoli. **Ne zaganjajte jih** – več jih ima
ohlapnejše pravice od sedanjih.

## Čakajoče migracije

| Datoteka | Kdaj | Kaj naredi |
|---|---|---|
| `migrations/20261224190000_restrict_craftsman_columns` | ob objavi v `main` (nova različica že teče) | Skrije kontaktne in plačilne podatke izvajalcev. Po uvedbi se aplikacije ne vrača na različico pred #818: ta bere `select('*')` in bi prenehala delovati. |
| `migrations/20261226161500_ai_guest_budget` | ob objavi v `main` | Dnevni proračun AI za goste (`ai_guest_budget`, `ai_guest_calls`). Dokler ni uvedena, `/api/v1/concierge` gostom vrača varen odgovor brez klica modela. |
| `migrations/20261226182000_concierge_sessions` | ob objavi v `main` | Seja AI Concierge za največ 24 ur (`concierge_sessions`). Dokler ni uvedena, concierge odgovarja brez spomina, kliki na čipe pa vrnejo varen odgovor. |
| `migrations/20261227080000_merge_duplicate_categories` | ob objavi v `main` | Izklopi podvojene kategorije `streha`, `selitve`, `ogrevanje` in `klimatizacija` (`is_active = false`) ter njihove povezave prenese na ohranjene. Nič ne izbriše. |
| `migrations/20261227120000_category_auto_assigned` | ob objavi v `main` | Stolpec `povprasevanja.category_auto_assigned` (privzeto `false`): povpraševanje čaka, da mu skrbnik dodeli kategorijo. Dokler ni uveden, oddaja z neznano storitvijo in seznam `/admin/povprasevanja` ne delujeta. |
| `migrations/20261227170000_inquiry_broadcast_columns` | ob objavi v `main` | Sprotno obvestilo o spremembi povpraševanja nosi samo stolpce, ki so odprti uporabnikom. |
| `migrations/20261227180000_restrict_inquiry_columns` | ob objavi v `main` | Uporabniške seje berejo samo naštete stolpce `povprasevanja` (`lib/dal/inquiry-columns.ts`). Prejšnja različica bere `select('*')` in bi prenehala delovati. |
| `migrations/20261227210000_inquiry_privacy_policy` | ob objavi v `main` | Stolpci `povprasevanja.privacy_policy_*`: čas in različica politike zasebnosti ob oddaji gosta. Dokler ni uvedena, oddaja brez računa ne deluje. |
| `migrations/20261229160000_retention_safeguards` | ob objavi v `main` | Varovalke brisanja po rokih: zadržanje (`retention_holds`), sprejete ponudbe, vračila, rezervacija datotek; obvestilo pred preklicem in podaljšanje (`inquiry_expiry`). Sama ničesar ne izbriše. Od uvedbe se odprto povpraševanje brez poslanega obvestila ne prekliče. |
| `migrations/20261231090000_joinery_category` | ob objavi v `main` | Doda kategorijo `mizarstvo`, izklopljeno (`is_active = false`). Vidna postane šele, ko jo skrbnik vklopi na `/admin/categories`. |
| `migrations/20261231100000_expiry_notice_delivery` | ob objavi v `main` | Povpraševanje se prekliče šele 7 dni po potrjeni dostavi obvestila (`email_logs.delivered_at`), ne po oddaji ponudniku. Brez Resendovega webhooka (`RESEND_WEBHOOK_SECRET`, dogodka `email.delivered` in `email.bounced`) se nič ne prekliče. |
| `migrations/20261231110000_account_deletion` | ob objavi v `main` | Omogoči izbris računa, ki ga je blokiral `escrow_audit_log`. Revizijski zapisi ostanejo; račun z dogovorom, delom, plačilom, oceno ali zadržanjem baza zavrne (`account_must_stay`). Sama ničesar ne izbriše. |
| `migrations_after_release/20261225100000_exploration_events` | pred vklopom `CONCIERGE_TRACE_ENABLED` | Tabela za sled AI Concierge. |
| `migrations_after_release/20261225100100_povprasevanja_approval_state` | pred vklopom `CONCIERGE_APPROVAL_ENABLED` (samo demo) | Stolpec `povprasevanja.approval_state`. |
| `migrations_after_release/20261228120000_external_providers` | pred vklopom `EXTERNAL_PROVIDERS_SYNC_ENABLED` | Tabeli `external_providers` in `external_provider_sync_runs` za izvajalce iz javnega registra. Dostop ima samo strežnik. |
| `migrations_after_release/20270102190000_business_name_length` | po preverbi, da nobeno ime ni daljše od 300 znakov (poizvedba je v datoteki), in z ločeno odobritvijo | Omeji dolžino `obrtnik_profiles.business_name`. Aplikacija je od nje neodvisna; brez nje AI pozivi ime omejijo sami. |

Po uvedbi vrstico iz tabele izbrišite.

## Pravila

- Nova sprememba = nova datoteka `YYYYMMDDHHMMSS_opis.sql`. Uvedenih datotek ne spreminjamo.
- V Supabase SQL urejevalniku sheme ne spreminjamo ročno.
- **Objava v `main` je hkrati uvedba migracij.** Supabase integracija z GitHubom ob objavi v `main` uvede vse
  čakajoče datoteke iz `migrations/`. Zato so migracije, ki morajo počakati na aplikacijo, v
  `migrations_after_release/`; v `migrations/` jih prestavite šele, ko nova različica teče.
  Če migracijo uvedete z orodjem, ki ji dodeli svojo verzijo (npr. MCP `apply_migration`), datoteko
  preimenujte v verzijo iz `supabase migration list`.
- Nova tabela: vklopite RLS in izrecno odvzemite pravice `anon` in `authenticated`; privzeto jih Supabase dodeli obema.
