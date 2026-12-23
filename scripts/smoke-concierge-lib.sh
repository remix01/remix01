# Shared by smoke-trace.sh and smoke-evidence.sh. Prints statuses, never bodies.
smoke_concierge() {
  local endpoint=$1 marker=$2 request_id=$3
  local url="${SMOKE_BASE_URL:-http://localhost:3000}/api/concierge/${endpoint}"
  local body status
  body=$(mktemp)
  trap 'rm -f "$body"' RETURN

  status=$(curl -sS -o "$body" -w '%{http_code}' "$url/00000000-0000-4000-8000-000000000000")
  if [[ $status != 404 ]]; then echo "[FAIL] unknown id: expected 404, got $status"; return 1; fi
  echo "[PASS] unknown id: 404"

  if [[ -z $request_id ]]; then echo "[SKIP] no requestId given"; return 0; fi
  status=$(curl -sS -o "$body" -w '%{http_code}' -H "Cookie: ${SMOKE_COOKIE:-}" "$url/$request_id")
  if [[ $status != 200 ]] || ! grep -qF "$marker" "$body"; then
    echo "[FAIL] given id: status $status (flag off, wrong owner, or no such trace gives 404)"; return 1
  fi
  echo "[PASS] given id: 200"
}
