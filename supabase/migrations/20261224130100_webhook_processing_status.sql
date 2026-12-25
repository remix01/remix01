-- Webhook reliability: a processing record for Stripe events and HTTP idempotency.
-- Additive, safe with the code that is live before this release.
-- Supersedes 20260515*_idempotency_keys and 20260519_event_processing_log_status,
-- which never reached production.

-- ── event_processing_log ────────────────────────────────────────────────────
-- The default is 'completed': event-bus consumers (lib/events/idempotency.ts)
-- insert a row only to mark an event as handled and do not set a status.
ALTER TABLE public.event_processing_log
  ADD COLUMN IF NOT EXISTS status     text NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS attempts   integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_at  timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

ALTER TABLE public.event_processing_log ALTER COLUMN status SET DEFAULT 'completed';

ALTER TABLE public.event_processing_log DROP CONSTRAINT IF EXISTS event_processing_log_status_check;
ALTER TABLE public.event_processing_log ADD CONSTRAINT event_processing_log_status_check
  CHECK (status IN ('processing', 'completed', 'failed'));

-- What needs attention: SELECT * FROM event_processing_log WHERE status <> 'completed'
CREATE INDEX IF NOT EXISTS event_processing_log_unfinished_idx
  ON public.event_processing_log (status, claimed_at) WHERE status <> 'completed';

-- ── idempotency_keys (lib/idempotency/withIdempotency.ts) ───────────────────
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  key             text PRIMARY KEY,
  status          text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed')),
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created_at ON public.idempotency_keys (created_at);

-- Stored responses can hold personal data: server only
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.idempotency_keys FROM anon, authenticated;
GRANT ALL ON public.idempotency_keys TO service_role;

NOTIFY pgrst, 'reload schema';
