-- Memory of one conversation with the AI concierge, for at most 24 hours.
-- `state` holds the collected details (slots) and counters. It can contain a place
-- and a description of the job, but no IP address and no other message text.
--
-- The server (service_role) reads and writes. A guest row (user_id IS NULL) is found
-- by the session_id in an httpOnly cookie, so nobody else can see it. Signed-in users
-- may read their own rows, without session_id: that value must stay in the cookie.

CREATE TABLE IF NOT EXISTS public.concierge_sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL UNIQUE,
  user_id    uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  state      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
-- session_id is indexed by its UNIQUE constraint.
CREATE INDEX IF NOT EXISTS idx_concierge_sessions_user_id ON public.concierge_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_concierge_sessions_expires_at ON public.concierge_sessions (expires_at);

ALTER TABLE public.concierge_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.concierge_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.concierge_sessions TO service_role;
GRANT SELECT (id, user_id, state, created_at, updated_at, expires_at) ON public.concierge_sessions TO authenticated;

DROP POLICY IF EXISTS "Users read their own concierge sessions" ON public.concierge_sessions;
CREATE POLICY "Users read their own concierge sessions" ON public.concierge_sessions
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
