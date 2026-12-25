-- 0.4 / 0.5 Tables and columns the application already uses and production never
-- got (the original files were not applied). Additive. Tables that only the
-- server uses have no policies and no grants for browser sessions.

-- ---------------------------------------------------------------------------
-- Matching
-- ---------------------------------------------------------------------------
-- A request without coordinates or category must still be able to wait for a retry
ALTER TABLE public.lead_retry_queue
  ALTER COLUMN lat DROP NOT NULL,
  ALTER COLUMN lng DROP NOT NULL,
  ALTER COLUMN category_id DROP NOT NULL,
  ALTER COLUMN user_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.lead_audit_log (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  povprasevanje_id uuid NOT NULL REFERENCES public.povprasevanja(id) ON DELETE CASCADE,
  status           text NOT NULL,
  actor_type       text NOT NULL,
  actor_id         uuid,
  response_time_ms bigint,
  conversion       boolean NOT NULL DEFAULT false,
  metadata         jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lead_audit_log_request ON public.lead_audit_log (povprasevanje_id, created_at);

-- ---------------------------------------------------------------------------
-- Notifications and the 2-hour guarantee
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type          text NOT NULL,
  recipient_id  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel       text NOT NULL CHECK (channel IN ('email', 'in_app', 'sms', 'push')),
  request_id    uuid REFERENCES public.povprasevanja(id) ON DELETE SET NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'failed', 'skipped')),
  error_message text,
  metadata      jsonb DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notification_logs_recipient ON public.notification_logs (recipient_id, type, sent_at DESC);

CREATE TABLE IF NOT EXISTS public.refund_triggers (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id            uuid NOT NULL REFERENCES public.povprasevanja(id) ON DELETE CASCADE,
  triggered_at          timestamptz NOT NULL DEFAULT now(),
  reason                text NOT NULL,
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'approved', 'processing', 'completed', 'failed', 'cancelled')),
  refund_amount_cents   integer,
  stripe_refund_id      text,
  processed_at          timestamptz,
  notes                 text,
  processed_by_admin_id uuid REFERENCES public.admin_users(id) ON DELETE SET NULL,
  metadata              jsonb DEFAULT '{}'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_refund_triggers_request ON public.refund_triggers (request_id);

CREATE TABLE IF NOT EXISTS public.device_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token        text NOT NULL UNIQUE,
  platform     text NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
  app_version  text,
  device_name  text,
  last_seen_at timestamptz DEFAULT now(),
  is_active    boolean DEFAULT true,
  created_at   timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON public.device_tokens (user_id, is_active);

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS device_info jsonb,
  ADD COLUMN IF NOT EXISTS updated_at  timestamptz DEFAULT now();

-- ---------------------------------------------------------------------------
-- Craftsman onboarding
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onboarding_state (
  user_id         uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  state           text NOT NULL,
  blocked_reasons text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Written by the AJPES check; without them the whole verification update failed
ALTER TABLE public.obrtnik_profiles
  ADD COLUMN IF NOT EXISTS ajpes_data        jsonb,
  ADD COLUMN IF NOT EXISTS ajpes_verified_at timestamptz;

ALTER TABLE public.referrals
  ADD COLUMN IF NOT EXISTS reward_granted boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Analytics and monitoring
-- ---------------------------------------------------------------------------
ALTER TABLE public.analytics_events
  ADD COLUMN IF NOT EXISTS price_min numeric,
  ADD COLUMN IF NOT EXISTS price_max numeric,
  ADD COLUMN IF NOT EXISTS rating    numeric;

ALTER TABLE public.agent_alerts
  ADD COLUMN IF NOT EXISTS session_id  text,
  ADD COLUMN IF NOT EXISTS count       integer,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz;

CREATE TABLE IF NOT EXISTS public.partner_insights (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id      uuid NOT NULL REFERENCES public.obrtnik_profiles(id) ON DELETE CASCADE,
  period_start    timestamptz NOT NULL,
  period_end      timestamptz NOT NULL,
  metrics         jsonb NOT NULL DEFAULT '{}'::jsonb,
  recommendations text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (partner_id, period_start, period_end)
);

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------
ALTER TABLE public.lead_audit_log    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_triggers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_tokens     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_state  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_insights  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_audit_log, public.notification_logs, public.refund_triggers,
              public.device_tokens, public.onboarding_state, public.partner_insights
  FROM anon, authenticated;
GRANT ALL ON public.lead_audit_log, public.notification_logs, public.refund_triggers,
             public.device_tokens, public.onboarding_state, public.partner_insights
  TO service_role;

-- /api/partner/insights writes with the craftsman's own session
GRANT SELECT, INSERT, UPDATE ON public.partner_insights TO authenticated;
DROP POLICY IF EXISTS "Partner manages own insights" ON public.partner_insights;
CREATE POLICY "Partner manages own insights" ON public.partner_insights
  FOR ALL TO authenticated
  USING (partner_id = (SELECT auth.uid())) WITH CHECK (partner_id = (SELECT auth.uid()));

NOTIFY pgrst, 'reload schema';
