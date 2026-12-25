#!/usr/bin/env bash
# Read-only smoke test for GET /api/concierge/evidence/[requestId].
# Usage: SMOKE_BASE_URL=http://localhost:3000 [SMOKE_COOKIE='sb-...'] scripts/smoke-evidence.sh [requestId]
# Without a requestId it only checks that unknown evidence answers 404.
set -euo pipefail
source "$(dirname "$0")/smoke-concierge-lib.sh"
smoke_concierge evidence '"recommendations":[' "${1:-}"
