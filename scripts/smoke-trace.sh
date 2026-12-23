#!/usr/bin/env bash
# Read-only smoke test for GET /api/concierge/trace/[requestId].
# Usage: SMOKE_BASE_URL=http://localhost:3000 [SMOKE_COOKIE='sb-...'] scripts/smoke-trace.sh [requestId]
# Without a requestId it only checks that an unknown trace answers 404.
set -euo pipefail
source "$(dirname "$0")/smoke-concierge-lib.sh"
smoke_concierge trace '"events":[' "${1:-}"
