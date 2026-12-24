-- Fixes for the customer request flow and for access gaps.
-- 1. povprasevanja: columns the app already writes, and the 'dodeljeno' status
-- 2. accept_ponudba: atomic offer acceptance
-- 3. Protected columns on profiles / obrtnik_profiles
-- 4. Privileged functions are no longer callable with the public API key

-- 1. Requests ---------------------------------------------------------------
ALTER TABLE public.povprasevanja
  ADD COLUMN IF NOT EXISTS lead_status text,
  ADD COLUMN IF NOT EXISTS lead_fingerprint text;

CREATE INDEX IF NOT EXISTS idx_povprasevanja_lead_fingerprint
  ON public.povprasevanja (lead_fingerprint, created_at DESC)
  WHERE lead_fingerprint IS NOT NULL;

-- 'dodeljeno' = sent directly to, or assigned to, one craftsman
ALTER TABLE public.povprasevanja DROP CONSTRAINT IF EXISTS povprasevanja_status_check;
ALTER TABLE public.povprasevanja ADD CONSTRAINT povprasevanja_status_check
  CHECK (status IN (
    'odprto', 'dodeljeno', 'v_teku', 'v_izvedbi', 'zakljuceno',
    'ocenjeno', 'sporno', 'preklicano', 'arhivirano'
  ));

-- The assigned craftsman could not read a request once it left 'odprto'
DROP POLICY IF EXISTS "Obrtnik sees assigned povprasevanja" ON public.povprasevanja;
CREATE POLICY "Obrtnik sees assigned povprasevanja" ON public.povprasevanja
  FOR SELECT TO authenticated
  USING (obrtnik_id = (SELECT auth.uid()));

-- 2. Offer acceptance ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_ponudba(
  p_ponudba_id uuid,
  p_povprasevanje_id uuid,
  p_narocnik_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_obrtnik_id uuid;
  v_owner_id uuid;
  v_pov_status text;
  v_ponudba_status text;
BEGIN
  -- NULL-safe: a caller without a session must not pass
  IF auth.uid() IS NULL OR p_narocnik_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Nimate dostopa do tega povpraševanja' USING ERRCODE = '42501';
  END IF;

  -- The row lock stops two offers being accepted at the same time
  SELECT narocnik_id, status INTO v_owner_id, v_pov_status
  FROM povprasevanja
  WHERE id = p_povprasevanje_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Povpraševanje ni najdeno';
  END IF;

  IF v_owner_id IS DISTINCT FROM p_narocnik_id THEN
    RAISE EXCEPTION 'Nimate dostopa do tega povpraševanja' USING ERRCODE = '42501';
  END IF;

  IF v_pov_status NOT IN ('odprto', 'dodeljeno') THEN
    RAISE EXCEPTION 'Povpraševanje ne dovoljuje sprejema ponudbe v trenutnem stanju';
  END IF;

  SELECT obrtnik_id, status INTO v_obrtnik_id, v_ponudba_status
  FROM ponudbe
  WHERE id = p_ponudba_id AND povprasevanje_id = p_povprasevanje_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ponudba ni najdena ali ne pripada temu povpraševanju';
  END IF;

  IF v_ponudba_status IS DISTINCT FROM 'poslana' THEN
    RAISE EXCEPTION 'Te ponudbe ni več mogoče sprejeti';
  END IF;

  UPDATE ponudbe SET status = 'sprejeta', accepted_at = now()
  WHERE id = p_ponudba_id;

  UPDATE ponudbe SET status = 'zavrnjena'
  WHERE povprasevanje_id = p_povprasevanje_id
    AND id <> p_ponudba_id
    AND status = 'poslana';

  UPDATE povprasevanja SET status = 'v_teku', obrtnik_id = v_obrtnik_id
  WHERE id = p_povprasevanje_id;

  RETURN v_obrtnik_id;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_ponudba(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_ponudba(uuid, uuid, uuid) TO authenticated, service_role;

-- 3. Protected columns ----------------------------------------------------------
-- SECURITY INVOKER on purpose: current_user is 'anon'/'authenticated' only for
-- direct API writes. The server key and SECURITY DEFINER functions are not limited.
CREATE OR REPLACE FUNCTION public.protect_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.role IS NOT NULL AND NEW.role NOT IN ('narocnik', 'obrtnik') THEN
      NEW.role := NULL;
    END IF;
    NEW.subscription_tier := 'start';
    NEW.stripe_customer_id := NULL;
    NEW.credit_balance := 0;
    NEW.is_suspended := false;
    NEW.flagged := false;
    NEW.ai_messages_used_today := 0;
    NEW.ai_total_tokens_used := 0;
    NEW.ai_total_cost_usd := 0;
    RETURN NEW;
  END IF;

  -- A new account may pick its role once
  IF NEW.role IS DISTINCT FROM OLD.role
     AND NOT (OLD.role IS NULL AND NEW.role IN ('narocnik', 'obrtnik')) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati: role' USING ERRCODE = '42501';
  END IF;

  IF (NEW.id, NEW.subscription_tier, NEW.stripe_customer_id, NEW.credit_balance,
      NEW.is_suspended, NEW.flagged, NEW.ai_messages_used_today,
      NEW.ai_messages_reset_at, NEW.ai_total_tokens_used, NEW.ai_total_cost_usd)
     IS DISTINCT FROM
     (OLD.id, OLD.subscription_tier, OLD.stripe_customer_id, OLD.credit_balance,
      OLD.is_suspended, OLD.flagged, OLD.ai_messages_used_today,
      OLD.ai_messages_reset_at, OLD.ai_total_tokens_used, OLD.ai_total_cost_usd) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_columns();

CREATE OR REPLACE FUNCTION public.protect_obrtnik_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.subscription_tier := 'start';
    NEW.plan_type := 'START';
    NEW.stripe_customer_id := NULL;
    NEW.stripe_subscription_id := NULL;
    NEW.is_verified := false;
    NEW.verification_status := 'pending';
    NEW.verified_at := NULL;
    NEW.blocked_reason := NULL;
    NEW.avg_rating := 0;
    NEW.total_reviews := 0;
    NEW.active_lead_count := 0;
    NEW.daily_leads_today := 0;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.subscription_tier, NEW.plan_type, NEW.stripe_customer_id,
      NEW.stripe_subscription_id, NEW.is_verified, NEW.verification_status,
      NEW.verified_at, NEW.blocked_reason, NEW.avg_rating, NEW.total_reviews,
      NEW.active_lead_count, NEW.daily_leads_today, NEW.daily_leads_reset_at,
      NEW.last_lead_assigned_at)
     IS DISTINCT FROM
     (OLD.id, OLD.subscription_tier, OLD.plan_type, OLD.stripe_customer_id,
      OLD.stripe_subscription_id, OLD.is_verified, OLD.verification_status,
      OLD.verified_at, OLD.blocked_reason, OLD.avg_rating, OLD.total_reviews,
      OLD.active_lead_count, OLD.daily_leads_today, OLD.daily_leads_reset_at,
      OLD.last_lead_assigned_at) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_obrtnik_profile_columns ON public.obrtnik_profiles;
CREATE TRIGGER trg_protect_obrtnik_profile_columns
  BEFORE INSERT OR UPDATE ON public.obrtnik_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_obrtnik_profile_columns();

-- 4. Privileged functions ---------------------------------------------------------
-- The app calls these with the server key, and pg_cron runs as the owner.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosecdef
      AND p.proname IN (
        'accept_task', 'assign_task', 'claim_task', 'complete_task', 'start_task',
        'expire_task', 'expire_tasks', 'expire_lead_assignment', 'mark_lead_responded',
        'increment_active_leads', 'increment_daily_leads',
        'escrow_auto_release', 'log_escrow_action',
        'archive_ai_usage_logs', 'cleanup_old_alerts', 'check_expired_povprasevanja',
        'refresh_ai_analytics', 'reset_daily_ai_quota', 'upsert_agent_cost_summary',
        'filter_tasks', 'hybrid_search_tasks',
        'github_create_file', 'github_create_file_direct'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END;
$$;

-- The app calls publish_task with the user's own session, so it checks ownership itself.
CREATE OR REPLACE FUNCTION public.publish_task(p_task_id uuid, p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND NOT public.is_admin() THEN
    IF auth.uid() IS NULL
       OR p_actor_id IS DISTINCT FROM auth.uid()
       OR NOT EXISTS (
         SELECT 1 FROM tasks
         WHERE id = p_task_id AND auth.uid() IN (created_by, customer_id)
       ) THEN
      RAISE EXCEPTION 'Nimate dostopa do te naloge' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE tasks SET status = 'published', published_at = now()
    WHERE id = p_task_id AND status = 'created';
  INSERT INTO task_events(task_id, event_type, actor_id)
    VALUES (p_task_id, 'published', p_actor_id);
END;
$$;

REVOKE ALL ON FUNCTION public.publish_task(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_task(uuid, uuid) TO authenticated, service_role;
