-- 0.1 Security & access control (safe with the currently deployed application).
-- The column restrictions that need the new application code are in
-- 20261224190000_restrict_craftsman_columns.sql.

-- ---------------------------------------------------------------------------
-- hitl_approvals: only an active admin or the designated approver may decide
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "approver_can_view"   ON public.hitl_approvals;
DROP POLICY IF EXISTS "approver_can_decide" ON public.hitl_approvals;
DROP POLICY IF EXISTS "admin_full_select"   ON public.hitl_approvals;
DROP POLICY IF EXISTS "admin_full_update"   ON public.hitl_approvals;
DROP POLICY IF EXISTS "hitl_select_authorised" ON public.hitl_approvals;
DROP POLICY IF EXISTS "hitl_decide_authorised" ON public.hitl_approvals;

CREATE POLICY "hitl_select_authorised" ON public.hitl_approvals
  FOR SELECT TO authenticated
  USING (approver_id = (SELECT auth.uid()) OR (SELECT public.is_admin()));

-- The decision is always signed by the person who makes it
CREATE POLICY "hitl_decide_authorised" ON public.hitl_approvals
  FOR UPDATE TO authenticated
  USING (
    status = 'pending'
    AND (
      approver_id = (SELECT auth.uid())
      OR (approver_id IS NULL AND (SELECT public.is_admin()))
    )
  )
  WITH CHECK (status IN ('approved', 'rejected') AND approver_id = (SELECT auth.uid()));

REVOKE ALL ON public.hitl_approvals FROM anon, authenticated;
GRANT SELECT ON public.hitl_approvals TO authenticated;
-- What is being approved (description, context, agent) cannot be edited
GRANT UPDATE (status, approver_id, approver_note, updated_at) ON public.hitl_approvals TO authenticated;

-- ---------------------------------------------------------------------------
-- ponudbe: neither party can rewrite the price or the status directly
-- ---------------------------------------------------------------------------
-- Offers are accepted only through accept_ponudba(), which runs as its owner
-- and therefore passes the first check.
CREATE OR REPLACE FUNCTION public.protect_ponudbe_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  v_editable text[];
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.price_estimate IS NOT NULL
     AND NEW.price_estimate <= 0
     AND (TG_OP = 'INSERT' OR NEW.price_estimate IS DISTINCT FROM OLD.price_estimate) THEN
    RAISE EXCEPTION 'Cena mora biti večja od 0' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'poslana') THEN
      RAISE EXCEPTION 'Nova ponudba ne more imeti statusa %', NEW.status USING ERRCODE = '42501';
    END IF;
    NEW.accepted_at := NULL;
    RETURN NEW;
  END IF;

  IF OLD.obrtnik_id = auth.uid() THEN
    IF OLD.status NOT IN ('draft', 'poslana') THEN
      RAISE EXCEPTION 'Zaključene ponudbe ni več mogoče spreminjati' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT (NEW.status IN ('umaknjena', 'preklicana') OR (OLD.status = 'draft' AND NEW.status = 'poslana')) THEN
      RAISE EXCEPTION 'Tega statusa ponudbe ni dovoljeno nastaviti' USING ERRCODE = '42501';
    END IF;
    v_editable := ARRAY[
      'status', 'message', 'title', 'description', 'notes', 'price_estimate', 'price_type',
      'available_date', 'validity_days', 'estimated_duration', 'attachments'
    ];
  ELSE
    -- The customer may only decline an offer that is still open
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NOT (OLD.status = 'poslana' AND NEW.status = 'zavrnjena') THEN
      RAISE EXCEPTION 'Tega statusa ponudbe ni dovoljeno nastaviti' USING ERRCODE = '42501';
    END IF;
    v_editable := ARRAY['status'];
  END IF;

  IF (to_jsonb(NEW) - v_editable) IS DISTINCT FROM (to_jsonb(OLD) - v_editable) THEN
    RAISE EXCEPTION 'Tega polja ponudbe ni dovoljeno spreminjati' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- 'umaknjena' is what withdrawPonudbaAction writes; production never got
-- 20260519143000, so withdrawing an offer failed there.
ALTER TABLE public.ponudbe DROP CONSTRAINT IF EXISTS ponudbe_status_check;
ALTER TABLE public.ponudbe ADD CONSTRAINT ponudbe_status_check
  CHECK (status IN ('draft', 'poslana', 'sprejeta', 'zavrnjena', 'preklicana', 'umaknjena'));

DROP TRIGGER IF EXISTS trg_protect_ponudbe_columns ON public.ponudbe;
CREATE TRIGGER trg_protect_ponudbe_columns
  BEFORE INSERT OR UPDATE ON public.ponudbe
  FOR EACH ROW EXECUTE FUNCTION public.protect_ponudbe_columns();

-- ---------------------------------------------------------------------------
-- offers (legacy): not public, and price/payment fields are server-only
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "offers_view_all" ON public.offers;
DROP POLICY IF EXISTS "offers_select_request_owner" ON public.offers;
CREATE POLICY "offers_select_request_owner" ON public.offers
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.service_requests r
    WHERE r.id = offers.request_id AND r.narocnik_id = (SELECT auth.uid())
  ));

REVOKE ALL ON public.offers FROM anon, authenticated;
GRANT SELECT ON public.offers TO authenticated;
GRANT INSERT (id, partner_id, request_id, title, description, price, estimated_duration, notes)
  ON public.offers TO authenticated;
GRANT UPDATE (title, description, estimated_duration, notes) ON public.offers TO authenticated;

-- ---------------------------------------------------------------------------
-- partners (legacy): own row only, no self-verification
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "partners_select_all" ON public.partners;

REVOKE ALL ON public.partners FROM anon, authenticated;
GRANT SELECT ON public.partners TO authenticated;
GRANT INSERT (id, user_id, company_name, description, phone_number, website, address, city, postal_code, category)
  ON public.partners TO authenticated;
GRANT UPDATE (company_name, description, phone_number, website, address, city, postal_code, category, updated_at)
  ON public.partners TO authenticated;

-- ---------------------------------------------------------------------------
-- obrtnik_profiles: extend the existing column guard with payout fields
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_obrtnik_profile_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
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
    NEW.stripe_account_id := NULL;
    NEW.stripe_onboarding_complete := false;
    NEW.is_verified := false;
    NEW.verification_status := 'pending';
    NEW.verified_at := NULL;
    NEW.blocked_reason := NULL;
    NEW.avg_rating := 0;
    NEW.total_reviews := 0;
    NEW.max_active_leads := 3;
    NEW.active_lead_count := 0;
    NEW.daily_leads_today := 0;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.subscription_tier, NEW.plan_type, NEW.stripe_customer_id,
      NEW.stripe_subscription_id, NEW.stripe_account_id, NEW.stripe_onboarding_complete,
      NEW.is_verified, NEW.verification_status, NEW.verified_at, NEW.blocked_reason,
      NEW.avg_rating, NEW.total_reviews, NEW.profile_status, NEW.is_claimed, NEW.source,
      NEW.max_active_leads, NEW.active_lead_count, NEW.daily_leads_today,
      NEW.daily_leads_reset_at, NEW.last_lead_assigned_at)
     IS DISTINCT FROM
     (OLD.id, OLD.subscription_tier, OLD.plan_type, OLD.stripe_customer_id,
      OLD.stripe_subscription_id, OLD.stripe_account_id, OLD.stripe_onboarding_complete,
      OLD.is_verified, OLD.verification_status, OLD.verified_at, OLD.blocked_reason,
      OLD.avg_rating, OLD.total_reviews, OLD.profile_status, OLD.is_claimed, OLD.source,
      OLD.max_active_leads, OLD.active_lead_count, OLD.daily_leads_today,
      OLD.daily_leads_reset_at, OLD.last_lead_assigned_at) THEN
    RAISE EXCEPTION 'Tega polja ni dovoljeno spreminjati' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------------
-- narocnik_placila ran with its owner's rights and exposed every payment
ALTER VIEW public.narocnik_placila SET (security_invoker = true);
REVOKE ALL ON public.narocnik_placila FROM anon, authenticated;
GRANT SELECT ON public.narocnik_placila TO authenticated;

-- Internal compatibility views with Stripe ids and contact data
REVOKE ALL ON public.partner_accounts, public.partners_view FROM anon, authenticated;

-- Curated public card of a verified craftsman: no contact data, no billing data.
-- It deliberately runs with its owner's rights, because the underlying rows in
-- profiles are not public.
DROP VIEW IF EXISTS public.obrtnik_public_view;
CREATE VIEW public.obrtnik_public_view WITH (security_barrier = true) AS
SELECT op.id, op.business_name, op.description, op.tagline, op.is_verified,
       op.avg_rating, op.total_reviews, op.is_available, op.subscription_tier,
       op.hourly_rate, op.service_radius_km, op.years_experience, op.working_since,
       op.response_time_hours, op.portfolio_cover_url, op.website_url,
       p.full_name, p.first_name, p.last_name, p.avatar_url,
       COALESCE(op.location_city, p.location_city) AS location_city, p.location_region
FROM public.obrtnik_profiles op
JOIN public.profiles p ON p.id = op.id
WHERE op.is_verified = true;

REVOKE ALL ON public.obrtnik_public_view FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.obrtnik_public_view TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
