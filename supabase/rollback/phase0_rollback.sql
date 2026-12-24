-- Emergency rollback of the six Phase 0 migrations
-- (20261224100000 .. 20261224130400). NOT a migration: run by hand, only with approval.
--
-- * Use only BEFORE the new application release writes data. The first check stops
--   the script when it would destroy payment or idempotency data; from then on, fix forward.
-- * It reopens the access gaps that 20261224130000 closed. If only one part causes trouble,
--   run only that part.
-- * On purpose it does NOT bring back escrow_auto_release() and its nightly job, nor the
--   right of every visitor to call log_escrow_action().
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.escrow_transactions WHERE amount_total_cents IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.commission_logs)
     OR EXISTS (SELECT 1 FROM public.event_processing_log WHERE status <> 'completed')
     OR EXISTS (SELECT 1 FROM public.escrow_disputes WHERE escrow_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.ponudbe WHERE status = 'umaknjena')
     OR EXISTS (SELECT 1 FROM public.lead_retry_queue
                WHERE lat IS NULL OR lng IS NULL OR category_id IS NULL OR user_id IS NULL) THEN
    RAISE EXCEPTION 'The new schema already holds data. Do not roll back: fix forward.';
  END IF;
END $$;

-- ── 20261224130400 ──────────────────────────────────────────────────────────
DROP TABLE public.partner_insights, public.onboarding_state, public.device_tokens,
           public.refund_triggers, public.notification_logs, public.lead_audit_log;
ALTER TABLE public.agent_alerts
  DROP COLUMN session_id, DROP COLUMN count, DROP COLUMN resolved_at;
ALTER TABLE public.analytics_events
  DROP COLUMN price_min, DROP COLUMN price_max, DROP COLUMN rating;
ALTER TABLE public.referrals DROP COLUMN reward_granted;
ALTER TABLE public.obrtnik_profiles DROP COLUMN ajpes_data, DROP COLUMN ajpes_verified_at;
ALTER TABLE public.push_subscriptions DROP COLUMN device_info, DROP COLUMN updated_at;
ALTER TABLE public.lead_retry_queue
  ALTER COLUMN lat SET NOT NULL, ALTER COLUMN lng SET NOT NULL,
  ALTER COLUMN category_id SET NOT NULL, ALTER COLUMN user_id SET NOT NULL;

-- ── 20261224130300 ──────────────────────────────────────────────────────────
DROP VIEW public.narocnik_placila;
DROP POLICY "Parties see escrow disputes" ON public.escrow_disputes;
DROP POLICY "Partner sees own escrow transactions" ON public.escrow_transactions;
ALTER TABLE public.commission_logs DROP COLUMN escrow_id;
ALTER TABLE public.escrow_disputes DROP COLUMN escrow_id;
DROP TRIGGER trg_escrow_transactions_updated_at ON public.escrow_transactions;
DROP INDEX public.uq_escrow_payment_intent, public.uq_escrow_transfer, public.uq_escrow_open_per_ponudba;
ALTER TABLE public.escrow_transactions
  DROP CONSTRAINT escrow_released_has_transfer,
  DROP CONSTRAINT escrow_amounts_add_up,
  DROP CONSTRAINT escrow_transactions_status_check,
  DROP COLUMN updated_at, DROP COLUMN inquiry_id, DROP COLUMN ponudba_id, DROP COLUMN partner_id,
  DROP COLUMN customer_email, DROP COLUMN amount_total_cents, DROP COLUMN commission_rate,
  DROP COLUMN commission_cents, DROP COLUMN payout_cents, DROP COLUMN stripe_refund_id,
  DROP COLUMN stripe_charge_id, DROP COLUMN stripe_capture_status,
  DROP COLUMN stripe_capture_completed_at, DROP COLUMN stripe_release_status,
  DROP COLUMN stripe_release_completed_at, DROP COLUMN paid_at, DROP COLUMN released_at,
  DROP COLUMN refunded_at, DROP COLUMN release_due_at, DROP COLUMN description,
  DROP COLUMN notes, DROP COLUMN lock_version;
ALTER TABLE public.escrow_transactions
  ADD CONSTRAINT escrow_transactions_status_check
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'reversed')),
  ALTER COLUMN amount SET NOT NULL,
  ALTER COLUMN type SET NOT NULL;
GRANT ALL ON public.escrow_transactions, public.escrow_disputes, public.escrow_holds,
             public.escrow_audit_log, public.commission_logs, public.payouts, public.event_processing_log
  TO anon, authenticated;
CREATE VIEW public.narocnik_placila AS
SELECT et.id, et.created_at, et.task_id, et.user_id AS narocnik_id, et.amount AS znesek_eur,
       et.currency, et.type, et.status, et.stripe_payment_intent_id, et.processed_at,
       pov.title AS povprasevanje_naziv, op.business_name AS obrtnik_naziv,
       h.payment_intent_id AS hold_payment_intent_id, h.status AS hold_status, h.held_at, h.released_at,
       EXISTS (SELECT 1 FROM public.escrow_disputes d
               WHERE d.hold_id = et.hold_id
                 AND d.status <> ALL (ARRAY['resolved_narocnik', 'resolved_obrtnik'])) AS ima_aktiven_spor
FROM public.escrow_transactions et
LEFT JOIN public.povprasevanja pov ON pov.id = et.task_id
LEFT JOIN public.obrtnik_profiles op ON op.id = pov.obrtnik_id
LEFT JOIN public.escrow_holds h ON h.id = et.hold_id;
GRANT ALL ON public.narocnik_placila TO anon, authenticated, service_role;

-- ── 20261224130200 ──────────────────────────────────────────────────────────
ALTER TABLE public.commission_logs
  DROP COLUMN total_amount, DROP COLUMN commission_amount, DROP COLUMN payout_amount,
  DROP COLUMN commission_rate, DROP COLUMN stripe_transfer_id, DROP COLUMN stripe_account_id,
  DROP COLUMN completed_at, DROP COLUMN captured_at, DROP COLUMN transferred_at,
  DROP COLUMN failed_at, DROP COLUMN refunded_at, DROP COLUMN transfer_attempts,
  DROP COLUMN last_error, DROP COLUMN last_attempted_at, DROP COLUMN notes;

-- ── 20261224130100 ──────────────────────────────────────────────────────────
DROP TABLE public.idempotency_keys;
ALTER TABLE public.event_processing_log
  DROP COLUMN status, DROP COLUMN attempts, DROP COLUMN claimed_at,
  DROP COLUMN failed_at, DROP COLUMN last_error;

-- ── 20261224130000 (reopens the access gaps) ────────────────────────────────
DROP VIEW public.obrtnik_public_view;
CREATE VIEW public.obrtnik_public_view WITH (security_invoker = true) AS
SELECT op.id, op.business_name, op.description, op.tagline, op.is_verified, op.avg_rating,
       op.total_reviews, op.is_available, op.subscription_tier, op.hourly_rate, op.service_radius_km,
       op.years_experience, op.working_since, op.response_time_hours, op.portfolio_cover_url,
       op.website_url, p.full_name, p.first_name, p.last_name, p.avatar_url, p.location_city,
       p.location_region, p.phone
FROM public.obrtnik_profiles op JOIN public.profiles p ON p.id = op.id
WHERE op.is_verified = true;
GRANT ALL ON public.obrtnik_public_view TO anon, authenticated, service_role;
GRANT ALL ON public.partner_accounts, public.partners_view TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.protect_obrtnik_profile_columns()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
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

REVOKE ALL (id, user_id, company_name, description, phone_number, website, address, city, postal_code, category, updated_at)
  ON public.partners FROM authenticated;
GRANT ALL ON public.partners TO anon, authenticated;
CREATE POLICY "partners_select_all" ON public.partners FOR SELECT USING (true);

DROP POLICY "offers_select_request_owner" ON public.offers;
REVOKE ALL (id, partner_id, request_id, title, description, price, estimated_duration, notes)
  ON public.offers FROM authenticated;
GRANT ALL ON public.offers TO anon, authenticated;
CREATE POLICY "offers_view_all" ON public.offers FOR SELECT USING (true);

DROP TRIGGER trg_protect_ponudbe_columns ON public.ponudbe;
DROP FUNCTION public.protect_ponudbe_columns();
ALTER TABLE public.ponudbe DROP CONSTRAINT ponudbe_status_check;
ALTER TABLE public.ponudbe ADD CONSTRAINT ponudbe_status_check
  CHECK (status IN ('draft', 'poslana', 'sprejeta', 'zavrnjena', 'preklicana'));

DROP POLICY "hitl_select_authorised" ON public.hitl_approvals;
DROP POLICY "hitl_decide_authorised" ON public.hitl_approvals;
REVOKE ALL (status, approver_id, approver_note, updated_at) ON public.hitl_approvals FROM authenticated;
GRANT ALL ON public.hitl_approvals TO anon, authenticated;
CREATE POLICY "approver_can_view" ON public.hitl_approvals FOR SELECT TO authenticated
  USING (approver_id = auth.uid() OR approver_id IS NULL);
CREATE POLICY "approver_can_decide" ON public.hitl_approvals FOR UPDATE TO authenticated
  USING (status = 'pending' AND (approver_id = auth.uid() OR approver_id IS NULL))
  WITH CHECK (status IN ('approved', 'rejected') AND approver_id = auth.uid());
CREATE POLICY "admin_full_select" ON public.hitl_approvals FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.role = 'admin'));
CREATE POLICY "admin_full_update" ON public.hitl_approvals FOR UPDATE TO authenticated
  USING (status = 'pending' AND EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.role = 'admin'))
  WITH CHECK (status IN ('approved', 'rejected'));

-- 20261224100000 changed nothing in production.
DELETE FROM supabase_migrations.schema_migrations
 WHERE version IN ('20261224100000', '20261224130000', '20261224130100',
                   '20261224130200', '20261224130300', '20261224130400');

NOTIFY pgrst, 'reload schema';
COMMIT;
