-- Objects that were created or changed by hand in production, outside the
-- migration history. Recorded so that a new database built from this folder is
-- the same as production.
--
-- In production this file does nothing: it stops at the first check.
DO $drift$
BEGIN
IF to_regclass('public.referrals') IS NOT NULL THEN
  RETURN;
END IF;

CREATE TABLE public.admin_alerts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  type text NOT NULL,
  severity text NOT NULL DEFAULT 'medium'::text,
  title text NOT NULL,
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open'::text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  dismissed_at timestamp with time zone,
  dismissed_by uuid,
  PRIMARY KEY (id)
);
ALTER TABLE public.admin_alerts ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.referrals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL,
  referred_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending'::text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone,
  PRIMARY KEY (id)
);
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.obrtnik_profiles
  ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone DEFAULT now(),
  ADD COLUMN IF NOT EXISTS profile_status text NOT NULL DEFAULT 'verified'::text,
  ADD COLUMN IF NOT EXISTS is_claimed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'signup'::text,
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public_full'::text;

ALTER TABLE public.ponudbe
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS auto_generated boolean NOT NULL DEFAULT false;

ALTER TABLE public.povprasevanja
  ADD COLUMN IF NOT EXISTS kategorija text;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone DEFAULT now(),
  ADD COLUMN IF NOT EXISTS referral_code text,
  ADD COLUMN IF NOT EXISTS credit_balance numeric DEFAULT 0;

ALTER TABLE public.ponudbe ALTER COLUMN auto_generated SET NOT NULL;

ALTER TABLE public.obrtnik_profiles ADD CONSTRAINT hourly_rate_positive CHECK ((hourly_rate > (0)::numeric));
ALTER TABLE public.obrtnik_profiles ADD CONSTRAINT obrtnik_profiles_profile_status_check CHECK ((profile_status = ANY (ARRAY['lead'::text, 'claimed'::text, 'verified'::text])));
ALTER TABLE public.obrtnik_profiles ADD CONSTRAINT obrtnik_profiles_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'import'::text, 'signup'::text])));
ALTER TABLE public.obrtnik_profiles ADD CONSTRAINT obrtnik_profiles_visibility_check CHECK ((visibility = ANY (ARRAY['public_limited'::text, 'public_full'::text])));
ALTER TABLE public.profiles ADD CONSTRAINT profiles_referral_code_key UNIQUE (referral_code);
ALTER TABLE public.referrals ADD CONSTRAINT referrals_referred_id_fkey FOREIGN KEY (referred_id) REFERENCES profiles(id);
ALTER TABLE public.referrals ADD CONSTRAINT referrals_referrer_id_fkey FOREIGN KEY (referrer_id) REFERENCES profiles(id);
ALTER TABLE public.obrtnik_profiles ADD CONSTRAINT years_experience_positive CHECK ((years_experience >= 0));

CREATE INDEX IF NOT EXISTS idx_admin_alerts_status_created_at ON public.admin_alerts USING btree (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_category_id ON public.analytics_events USING btree (category_id);
CREATE INDEX IF NOT EXISTS idx_analytics_event_occurred ON public.analytics_events USING btree (event, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_partner_id ON public.analytics_events USING btree (partner_id);
CREATE INDEX IF NOT EXISTS idx_analytics_task_id ON public.analytics_events USING btree (task_id);
CREATE INDEX IF NOT EXISTS idx_obrtnik_profiles_hourly_rate ON public.obrtnik_profiles USING btree (hourly_rate);
CREATE INDEX IF NOT EXISTS idx_obrtnik_profiles_id ON public.obrtnik_profiles USING btree (id);
CREATE INDEX IF NOT EXISTS idx_obrtnik_profiles_updated_at ON public.obrtnik_profiles USING btree (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_obrtnik_profiles_years_experience ON public.obrtnik_profiles USING btree (years_experience);

ALTER TABLE public.admin_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_approval_transitions ENABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS public.expire_tasks(); -- the return type changed

CREATE OR REPLACE FUNCTION public.expire_tasks()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  expired_count integer := 0;
BEGIN
  WITH newly_expired AS (
    UPDATE tasks
    SET status = 'expired'
    WHERE status IN ('published', 'claimed', 'accepted', 'in_progress')
      AND sla_expires_at IS NOT NULL
      AND sla_expires_at < now()
    RETURNING id
  )
  INSERT INTO task_events (task_id, event_type, payload)
  SELECT
    id,
    'expired',
    '{"reason": "SLA deadline passed - automated expiry"}'::jsonb
  FROM newly_expired;

  GET DIAGNOSTICS expired_count = ROW_COUNT;
  RETURN expired_count;
END;
$function$;
CREATE OR REPLACE FUNCTION public.github_encode_path(p_path text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_segments TEXT[];
  v_encoded_segments TEXT[];
  v_segment TEXT;
  i INT;
BEGIN
  v_segments := string_to_array(p_path, '/');
  v_encoded_segments := ARRAY[]::TEXT[];
  
  FOR i IN 1..array_length(v_segments, 1) LOOP
    v_segment := v_segments[i];
    v_segment := replace(v_segment, '(', '%28');
    v_segment := replace(v_segment, ')', '%29');
    v_segment := replace(v_segment, ' ', '%20');
    v_encoded_segments := array_append(v_encoded_segments, v_segment);
  END LOOP;
  
  RETURN array_to_string(v_encoded_segments, '/');
END;
$function$;
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN 
  NEW.updated_at = now(); 
  RETURN NEW; 
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_obrtnik_profiles_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$function$;

CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER obrtnik_profiles_updated_at BEFORE UPDATE ON public.obrtnik_profiles FOR EACH ROW EXECUTE FUNCTION update_obrtnik_profiles_updated_at();
CREATE TRIGGER update_obrtnik_profiles_updated_at BEFORE UPDATE ON public.obrtnik_profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_povprasevanja_updated_at ON public.povprasevanja;
DROP FUNCTION IF EXISTS public.update_povprasevanja_updated_at();

DROP POLICY IF EXISTS "admin_users_select_combined" ON public."admin_users";

DROP POLICY IF EXISTS "System can insert matches" ON public."agent_matches";

DROP POLICY IF EXISTS "conversation_insert_service" ON public."conversation";

DROP POLICY IF EXISTS "conversation_update_service" ON public."conversation";

DROP POLICY IF EXISTS "message_insert_service" ON public."message";

DROP POLICY IF EXISTS "payment_insert_service" ON public."payment";

DROP POLICY IF EXISTS "payment_update_service" ON public."payment";

DROP POLICY IF EXISTS "user_insert_service" ON public."user";

DROP POLICY IF EXISTS "violation_insert_service" ON public."violation";

DROP POLICY IF EXISTS admin_alerts_service_role_all ON public.admin_alerts;
CREATE POLICY admin_alerts_service_role_all ON public.admin_alerts AS PERMISSIVE FOR ALL TO public
  USING ((auth.role() = 'service_role'::text))
  WITH CHECK ((auth.role() = 'service_role'::text));
DROP POLICY IF EXISTS "Service role can insert audit logs" ON public.admin_audit_log;
CREATE POLICY "Service role can insert audit logs" ON public.admin_audit_log AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can insert matches" ON public.agent_matches;
CREATE POLICY "Service role can insert matches" ON public.agent_matches AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can insert AI usage logs" ON public.ai_usage_logs;
CREATE POLICY "Service role can insert AI usage logs" ON public.ai_usage_logs AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS admin_read_analytics_events ON public.analytics_events;
CREATE POLICY admin_read_analytics_events ON public.analytics_events AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.role = 'admin'::text)))));
DROP POLICY IF EXISTS "Service role can insert conversations" ON public.conversation;
CREATE POLICY "Service role can insert conversations" ON public.conversation AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can update conversations" ON public.conversation;
CREATE POLICY "Service role can update conversations" ON public.conversation AS PERMISSIVE FOR UPDATE TO service_role
  USING (true)
  WITH CHECK (true);
DROP POLICY IF EXISTS admin_read_event_log ON public.event_log;
CREATE POLICY admin_read_event_log ON public.event_log AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.role = 'admin'::text)))));
DROP POLICY IF EXISTS "Users can read own inquiries" ON public.inquiries;
CREATE POLICY "Users can read own inquiries" ON public.inquiries AS PERMISSIVE FOR SELECT TO public
  USING ((email = (( SELECT users.email
   FROM auth.users
  WHERE (users.id = ( SELECT auth.uid() AS uid))))::text));
DROP POLICY IF EXISTS inquiries_select_combined ON public.inquiries;
CREATE POLICY inquiries_select_combined ON public.inquiries AS PERMISSIVE FOR SELECT TO public
  USING (((( SELECT auth.email() AS email) = email) OR ( SELECT (EXISTS ( SELECT 1
           FROM admin_users
          WHERE (admin_users.auth_user_id = ( SELECT auth.uid() AS uid)))) AS "exists")));
DROP POLICY IF EXISTS "Service role can insert messages" ON public.message;
CREATE POLICY "Service role can insert messages" ON public.message AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS "Admins can manage all obrtnik_profiles" ON public.obrtnik_profiles;
CREATE POLICY "Admins can manage all obrtnik_profiles" ON public.obrtnik_profiles AS PERMISSIVE FOR ALL TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM admin_users
  WHERE ((admin_users.auth_user_id = ( SELECT auth.uid() AS uid)) AND (admin_users.aktiven = true)))));
DROP POLICY IF EXISTS "Public can view obrtnik_profiles" ON public.obrtnik_profiles;
CREATE POLICY "Public can view obrtnik_profiles" ON public.obrtnik_profiles AS PERMISSIVE FOR SELECT TO anon, authenticated
  USING (true);
DROP POLICY IF EXISTS "Users can insert own obrtnik_profile" ON public.obrtnik_profiles;
CREATE POLICY "Users can insert own obrtnik_profile" ON public.obrtnik_profiles AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK ((( SELECT auth.uid() AS uid) = id));
DROP POLICY IF EXISTS "Users can read own obrtnik_profile" ON public.obrtnik_profiles;
CREATE POLICY "Users can read own obrtnik_profile" ON public.obrtnik_profiles AS PERMISSIVE FOR SELECT TO authenticated
  USING ((( SELECT auth.uid() AS uid) = id));
DROP POLICY IF EXISTS "Users can update own obrtnik_profile" ON public.obrtnik_profiles;
CREATE POLICY "Users can update own obrtnik_profile" ON public.obrtnik_profiles AS PERMISSIVE FOR UPDATE TO authenticated
  USING ((( SELECT auth.uid() AS uid) = id))
  WITH CHECK ((( SELECT auth.uid() AS uid) = id));
DROP POLICY IF EXISTS "Users cannot delete obrtnik_profile" ON public.obrtnik_profiles;
CREATE POLICY "Users cannot delete obrtnik_profile" ON public.obrtnik_profiles AS PERMISSIVE FOR DELETE TO authenticated
  USING (false);
DROP POLICY IF EXISTS "Service role can insert payments" ON public.payment;
CREATE POLICY "Service role can insert payments" ON public.payment AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can update payments" ON public.payment;
CREATE POLICY "Service role can update payments" ON public.payment AS PERMISSIVE FOR UPDATE TO service_role
  USING (true)
  WITH CHECK (true);
DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own ON public.profiles AS PERMISSIVE FOR INSERT TO public
  WITH CHECK ((auth.uid() = id));
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles AS PERMISSIVE FOR SELECT TO public
  USING ((auth.uid() = id));
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles AS PERMISSIVE FOR UPDATE TO public
  USING ((auth.uid() = id));
DROP POLICY IF EXISTS "Service role full access on risk_scores" ON public.risk_scores;
CREATE POLICY "Service role full access on risk_scores" ON public.risk_scores AS PERMISSIVE FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can insert users" ON public."user";
CREATE POLICY "Service role can insert users" ON public."user" AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can insert violations" ON public.violation;
CREATE POLICY "Service role can insert violations" ON public.violation AS PERMISSIVE FOR INSERT TO service_role
  WITH CHECK (true);

END
$drift$;
