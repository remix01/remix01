#!/usr/bin/env bash
# Access, money and audit rules on a real Postgres that is built from supabase/migrations.
#
#   pnpm test:database
#
# The database is thrown away afterwards. It runs inside scripts/isolated.sh, without any network and
# without a TCP port, and no address or key is read from the surroundings. Needs Postgres 16 with pgvector:
#   apt-get install postgresql-16 postgresql-16-pgvector
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ "${LIFTGO_ISOLATED:-}" == 1 ]] || exec scripts/isolated.sh scripts/test-database.sh "$@"

bin=/usr/lib/postgresql/16/bin
[[ -x "$bin/initdb" && -f /usr/share/postgresql/16/extension/vector.control ]] || { echo "Postgres 16 with pgvector is missing" >&2; exit 2; }
directory="$(mktemp -d)"
server=()
# Postgres does not run as root
if [[ $(id -u) == 0 ]]; then chown postgres "$directory"; chmod a+x "$(dirname "$directory")"; server=(setpriv --reuid postgres --regid postgres --clear-groups); fi
"${server[@]}" "$bin/initdb" -D "$directory/data" -U postgres --auth=trust -E UTF8 --no-sync >/dev/null
trap '"${server[@]}" "$bin/pg_ctl" -D "$directory/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$directory"' EXIT
"${server[@]}" "$bin/pg_ctl" -D "$directory/data" -w -l "$directory/log" start \
  -o "-k $directory -c listen_addresses='' -c fsync=off -c wal_level=logical" >/dev/null

export PGHOST="$directory" PGUSER=postgres PGDATABASE=liftgo PGOPTIONS='-c client_min_messages=warning'
createdb liftgo
run() { psql -X -q -A -t -v ON_ERROR_STOP=1 "$@"; }
run -f __tests__/database/supabase.sql
for file in supabase/migrations/*.sql; do
  # Extensions of the Supabase platform: supabase.sql has a stand-in for what the migrations use of them
  sed -E 's/^create extension .*"?\b(hypopg|index_advisor|pg_cron|pg_graphql|pg_net|pgmq|supabase_vault|postgis)\b.*$/-- &/I' "$file" > "$directory/migration.sql"
  run -f "$directory/migration.sql" >/dev/null || { echo "Migration $(basename "$file") failed" >&2; exit 1; }
done
echo "Built from $(ls supabase/migrations/*.sql | wc -l) migrations."

[[ "${1:-}" != --psql ]] || { shift; psql -X "$@"; exit; }
failed=0
for file in __tests__/database/*.test.sql; do
  if run -f "$file" > "$directory/output" 2>&1; then echo "PASS $(basename "$file"): $(grep -c '^ok ' "$directory/output") checks"
  else echo "FAIL $(basename "$file")"; cat "$directory/output"; failed=1; fi
done
exit $failed
