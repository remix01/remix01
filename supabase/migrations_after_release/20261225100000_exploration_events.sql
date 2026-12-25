-- AI Concierge exploration trace. Additive and idempotent.
-- NOT applied automatically: run manually before enabling CONCIERGE_TRACE_ENABLED.
-- payload never contains the customer's message; signed-in requests carry
-- payload.user_id, which identifies the owner for RLS.

CREATE TABLE IF NOT EXISTS public.exploration_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  event_type text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_exploration_events_request_id ON public.exploration_events (request_id);
CREATE INDEX IF NOT EXISTS idx_exploration_events_event_type ON public.exploration_events (event_type);
CREATE INDEX IF NOT EXISTS idx_exploration_events_created_at ON public.exploration_events (created_at);

ALTER TABLE public.exploration_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.exploration_events FROM anon, authenticated;
GRANT SELECT ON public.exploration_events TO authenticated;
GRANT ALL ON public.exploration_events TO service_role;

DROP POLICY IF EXISTS "exploration_events_service_insert" ON public.exploration_events;
CREATE POLICY "exploration_events_service_insert" ON public.exploration_events
  FOR INSERT TO service_role WITH CHECK (true);

DROP POLICY IF EXISTS "exploration_events_service_select" ON public.exploration_events;
CREATE POLICY "exploration_events_service_select" ON public.exploration_events
  FOR SELECT TO service_role USING (true);

-- Guest events have no user_id, so only the service role can read them.
DROP POLICY IF EXISTS "exploration_events_owner_select" ON public.exploration_events;
CREATE POLICY "exploration_events_owner_select" ON public.exploration_events
  FOR SELECT TO authenticated
  USING (payload->>'user_id' = (SELECT auth.uid())::text);

NOTIFY pgrst, 'reload schema';
