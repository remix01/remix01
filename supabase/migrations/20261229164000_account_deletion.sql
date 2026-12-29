-- Deleting an account always failed: escrow_audit_log ignored every UPDATE, also the one by which its
-- foreign key clears performed_by. That failure also kept data that must stay, so a guard replaces it.
-- Deletes nothing by itself.

-- 1. The log stays append-only. The one change let through: a reference whose row is gone becomes NULL.
CREATE OR REPLACE FUNCTION public.guard_escrow_audit_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_refs text[] := ARRAY['performed_by', 'transaction_id', 'hold_id'];
BEGIN
  IF to_jsonb(NEW) - v_refs = to_jsonb(OLD) - v_refs
     AND (NEW.performed_by IS NOT DISTINCT FROM OLD.performed_by OR (NEW.performed_by IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = OLD.performed_by)))
     AND (NEW.transaction_id IS NOT DISTINCT FROM OLD.transaction_id OR (NEW.transaction_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.escrow_transactions WHERE id = OLD.transaction_id)))
     AND (NEW.hold_id IS NOT DISTINCT FROM OLD.hold_id OR (NEW.hold_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.escrow_holds WHERE id = OLD.hold_id)))
  THEN
    RETURN NEW;
  END IF;
  RETURN NULL;  -- ignored, as before
END $$;

DROP TRIGGER IF EXISTS trg_guard_escrow_audit_update ON public.escrow_audit_log;
CREATE TRIGGER trg_guard_escrow_audit_update
  BEFORE UPDATE ON public.escrow_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.guard_escrow_audit_update();
DROP RULE IF EXISTS escrow_audit_no_update ON public.escrow_audit_log;  -- after the trigger, so never unguarded

-- 2. An account goes with its inquiries, offers, messages and reviews. It stays while any of them is
--    part of an agreement, work, payment, dispute, review or hold (see inquiry_must_stay).
CREATE OR REPLACE FUNCTION public.account_must_stay(p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.escrow_transactions e WHERE p_id IN (e.user_id, e.partner_id))
    OR EXISTS (SELECT 1 FROM public.commission_logs c WHERE c.partner_id = p_id)
    OR EXISTS (SELECT 1 FROM public.ocene r WHERE p_id IN (r.narocnik_id, r.obrtnik_id))
    OR EXISTS (SELECT 1 FROM public.obrtnik_reviews r WHERE p_id IN (r.reviewer_id, r.obrtnik_id))
    OR EXISTS (SELECT 1 FROM public.job_reports j WHERE j.obrtnik_id = p_id)
    OR EXISTS (SELECT 1 FROM public.agent_job_reports j WHERE j.obrtnik_id = p_id)
    OR EXISTS (
      SELECT 1 FROM public.povprasevanja q
      WHERE p_id IN (q.narocnik_id, q.obrtnik_id, q.assigned_to)
        AND (q.status NOT IN ('odprto', 'preklicano', 'arhivirano') OR public.inquiry_must_stay(q.id)))
    OR EXISTS (SELECT 1 FROM public.ponudbe o WHERE o.obrtnik_id = p_id AND (o.status = 'sprejeta' OR o.accepted_at IS NOT NULL))
    OR EXISTS (
      SELECT 1
      FROM public.retention_holds h
      WHERE h.released_at IS NULL
        AND (h.craftsman_id = p_id
          OR h.email = (SELECT lower(u.email) FROM public.profiles u WHERE u.id = p_id)
          -- a hold on an inquiry also keeps the offers in it
          OR EXISTS (
            SELECT 1
            FROM public.ponudbe o
            JOIN public.povprasevanja q ON q.id = o.povprasevanje_id
            LEFT JOIN public.profiles c ON c.id = q.narocnik_id
            WHERE o.obrtnik_id = p_id
              AND (h.inquiry_id = q.id OR h.email IN (lower(q.stranka_email), lower(c.email))))));
$$;

CREATE OR REPLACE FUNCTION public.guard_account_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(7201);  -- same order as holds and the retention job
  -- Wait for whoever is changing these rows, for example accepting an offer, and keep the next one out
  PERFORM 1 FROM public.profiles WHERE id = OLD.id FOR UPDATE;
  PERFORM 1 FROM public.obrtnik_profiles WHERE id = OLD.id FOR UPDATE;
  PERFORM 1 FROM public.povprasevanja q WHERE OLD.id IN (q.narocnik_id, q.obrtnik_id, q.assigned_to) ORDER BY q.id FOR UPDATE;
  PERFORM 1 FROM public.ponudbe o
    WHERE o.obrtnik_id = OLD.id
      OR o.povprasevanje_id IN (SELECT q.id FROM public.povprasevanja q WHERE q.narocnik_id = OLD.id)
    ORDER BY o.id FOR UPDATE;
  IF public.account_must_stay(OLD.id) THEN
    RAISE EXCEPTION 'Account has data that must stay' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS trg_guard_account_deletion ON public.profiles;
CREATE TRIGGER trg_guard_account_deletion
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_account_deletion();

REVOKE ALL ON FUNCTION public.guard_escrow_audit_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_account_deletion() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.account_must_stay(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_must_stay(uuid) TO service_role;

-- 3. A customer's messages go with the inquiry. Check them at the end of the transaction, not before
--    the inquiry is gone. A craftsman who wrote to somebody else's inquiry is still refused.
ALTER TABLE public.sporocila ALTER CONSTRAINT sporocila_sender_id_fkey DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.sporocila ALTER CONSTRAINT sporocila_receiver_id_fkey DEFERRABLE INITIALLY DEFERRED;
