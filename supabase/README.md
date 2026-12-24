# Shema baze

`migrations/` je edini vir resnice za shemo. Vsebuje natanko dvoje:

1. **Zgodovino produkcije** – datoteke do `20261224081729`, izvožene iz
   `supabase_migrations.schema_migrations`, z istimi verzijami in vsebino.
2. **Čakajoče migracije** – novejše datoteke, ki v produkciji še niso uvedene.

`rollback/` vsebuje skripte za povrnitev; zaženejo se samo ročno in z odobritvijo.

`migrations_legacy/` je arhiv starih datotek. Nekatere so bile v produkciji uvedene pod
drugo verzijo, nekatere ročno, nekatere nikoli. **Ne zaganjajte jih** – več jih ima
ohlapnejše pravice od sedanjih.

## Čakajoče migracije

| Datoteka | Kdaj | Kaj naredi |
|---|---|---|
| `20261224100000_production_drift` | pred objavo | V produkciji nič. Zapiše objekte, ki so bili tam ustvarjeni ročno, da je nova baza enaka produkciji. |
| `20261224130000_security_access_control` | pred objavo | HITL odločitve, zaščita cen in statusov ponudb, stare tabele, javna kartica izvajalca |
| `20261224130100_webhook_processing_status` | pred objavo | Evidenca obdelave webhookov, `idempotency_keys` |
| `20261224130200_commission_logs_missing_columns` | pred objavo | Manjkajoča commission migracija |
| `20261224130300_escrow_alignment` | pred objavo | Escrow stolpci, omejitve in pravice; ukine nočni SQL posel, ki je sredstva označil kot izplačana brez Stripa |
| `20261224130400_missing_application_objects` | pred objavo | Tabele in stolpci, ki jih aplikacija že uporablja |
| `migrations_after_release/20261224190000_restrict_craftsman_columns` | **šele po objavi nove različice** | Skrije kontaktne in plačilne podatke izvajalcev. Stara različica bere `select('*')` in bi prenehala delovati. |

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
