#!/usr/bin/env bash
# Eight customers' clicks at once on a real Postgres: exactly one offer may be accepted.
# Only for a throwaway local database (it creates and drops its own):
#   bash __tests__/sql/accept_ponudba_race.sh          # uses PGHOST, PGPORT, PGUSER of a local server
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${PGHOST:-/tmp}" in /*|localhost|127.0.0.1) ;; *) echo "Only a local server is allowed"; exit 2 ;; esac
unset PGSERVICE DATABASE_URL
db="liftgo_race_$$"
createdb "$db"; trap 'dropdb --if-exists "$db"' EXIT
run() { psql -X -q -A -t -v ON_ERROR_STOP=1 -d "$db" "$@"; }

run <<'SQL'
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TABLE povprasevanja (id uuid PRIMARY KEY, narocnik_id uuid, obrtnik_id uuid, status text);
CREATE TABLE ponudbe (id uuid PRIMARY KEY, povprasevanje_id uuid, obrtnik_id uuid, status text, accepted_at timestamptz);
SQL
# The real function, not a copy
sed -n '/^CREATE OR REPLACE FUNCTION public.accept_ponudba/,/TO authenticated, service_role/p' \
  supabase/migrations/20261224081729_request_status_and_direct_accept.sql | run

u() { printf '%08d-0000-4000-8000-000000000000' "$1"; }
accept() { # customer offer
  run -c "SET test.uid = '$1'" -c "SET ROLE authenticated" -c "SELECT accept_ponudba('$2', '$(u 1)', '$1')" 2>&1
}
fail() { echo "FAIL: $1"; exit 1; }

for round in 1 2 3 4 5; do
  run -c "TRUNCATE povprasevanja, ponudbe" -c "INSERT INTO povprasevanja VALUES ('$(u 1)', '$(u 2)', NULL, 'odprto')" \
      -c "INSERT INTO ponudbe SELECT (lpad((100 + i)::text, 8, '0') || '-0000-4000-8000-000000000000')::uuid, '$(u 1)', gen_random_uuid(), 'poslana' FROM generate_series(1, 8) i"
  pids=()
  for i in $(seq 1 8); do accept "$(u 2)" "$(u $((100 + i)))" >/dev/null & pids+=($!); done
  ok=0; for pid in "${pids[@]}"; do if wait "$pid"; then ok=$((ok + 1)); fi; done
  [ "$ok" = 1 ] || fail "$ok offers were accepted at once"
  [ "$(run -c "SELECT count(*) FILTER (WHERE status = 'sprejeta') || '/' || count(*) FILTER (WHERE status = 'zavrnjena') FROM ponudbe")" = '1/7' ] || fail 'offers'
  [ "$(run -c "SELECT count(*) FROM povprasevanja p JOIN ponudbe o ON o.obrtnik_id = p.obrtnik_id WHERE p.status = 'v_teku' AND o.status = 'sprejeta'")" = 1 ] || fail 'request'
done

run -c "UPDATE povprasevanja SET status = 'odprto'" -c "UPDATE ponudbe SET status = 'poslana'"
out="$(accept "$(u 3)" "$(u 101)" || true)"
[[ "$out" == *'Nimate dostopa'* ]] || fail "another customer: $out"
out="$(run -c "SET ROLE authenticated" -c "SELECT accept_ponudba('$(u 102)', '$(u 1)', '$(u 2)')" 2>&1 || true)"
[[ "$out" == *'Nimate dostopa'* ]] || fail "no session: $out"
echo 'OK: one of eight simultaneous acceptances wins, strangers are refused'
