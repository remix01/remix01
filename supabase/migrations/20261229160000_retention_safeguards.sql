-- Safeguards for deletion by the deadlines in the privacy policy, and notice before an open inquiry
-- is cancelled. Deletes nothing by itself: the job only counts until RETENTION_DELETE_ENABLED=true.

-- 1. Holds: data that must stay although its deadline has passed. Written by administrators with the
--    service role; released_at ends a hold.
CREATE TABLE IF NOT EXISTS public.retention_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reason text NOT NULL CHECK (reason IN ('dispute', 'payment', 'incident', 'gdpr_request', 'legal')),
  inquiry_id uuid,      -- no foreign key: a released hold must not keep the inquiry
  email text,           -- every inquiry and e-mail log of this address
  file_name text,       -- in the bucket inquiry-attachments
  craftsman_id uuid,    -- certificates
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  CHECK (num_nonnulls(inquiry_id, email, file_name, craftsman_id) = 1)
);

-- 2. Files about to be removed from storage. An inquiry cannot take one of them at that moment.
CREATE TABLE IF NOT EXISTS public.retention_file_claims (
  name text PRIMARY KEY,
  claimed_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Notice before cancelling, and extension by the customer.
CREATE TABLE IF NOT EXISTS public.inquiry_expiry (
  inquiry_id uuid PRIMARY KEY REFERENCES public.povprasevanja(id) ON DELETE CASCADE,
  notice_at timestamptz,
  extended_at timestamptz
);

ALTER TABLE public.retention_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retention_file_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inquiry_expiry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retention_holds, public.retention_file_claims, public.inquiry_expiry FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.retention_holds, public.retention_file_claims, public.inquiry_expiry TO service_role;

-- Two locks order the job and everything that could still save the data it is about to delete.
-- 7201: holds and inquiries. 7202: files.
CREATE OR REPLACE FUNCTION public.guard_retention_hold()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(7201);
  PERFORM pg_advisory_xact_lock(7202);
  NEW.email := lower(trim(NEW.email));
  -- Say so instead of accepting a hold on data that is already gone
  IF NEW.inquiry_id IS NOT NULL AND NEW.released_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.povprasevanja WHERE id = NEW.inquiry_id) THEN
    RAISE EXCEPTION 'Inquiry % does not exist', NEW.inquiry_id;
  END IF;
  IF NEW.file_name IS NOT NULL AND NEW.released_at IS NULL AND EXISTS (
    SELECT 1 FROM public.retention_file_claims WHERE name = NEW.file_name AND claimed_at > now() - interval '10 minutes'
  ) THEN
    RAISE EXCEPTION 'File is being removed';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_guard_retention_hold ON public.retention_holds;
CREATE TRIGGER trg_guard_retention_hold
  BEFORE INSERT OR UPDATE ON public.retention_holds
  FOR EACH ROW EXECUTE FUNCTION public.guard_retention_hold();

-- An agreement, work, payment, dispute, review or hold: such an inquiry is neither cancelled nor deleted.
-- Disputes hang on an escrow transaction.
CREATE OR REPLACE FUNCTION public.inquiry_must_stay(p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.escrow_transactions e WHERE e.inquiry_id = p_id)
    OR EXISTS (SELECT 1 FROM public.commission_logs c WHERE c.inquiry_id = p_id)
    OR EXISTS (SELECT 1 FROM public.refund_triggers r WHERE r.request_id = p_id)
    OR EXISTS (SELECT 1 FROM public.job_reports j WHERE j.povprasevanje_id = p_id)
    OR EXISTS (SELECT 1 FROM public.agent_job_reports j WHERE j.povprasevanje_id = p_id)
    OR EXISTS (
      SELECT 1 FROM public.ponudbe o
      WHERE o.povprasevanje_id = p_id
        AND (o.status = 'sprejeta' OR o.accepted_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM public.ocene r WHERE r.ponudba_id = o.id)
          OR EXISTS (SELECT 1 FROM public.escrow_transactions e WHERE e.ponudba_id = o.id)
          OR EXISTS (SELECT 1 FROM public.job_reports j WHERE j.ponudba_id = o.id)
          OR EXISTS (SELECT 1 FROM public.agent_job_reports j WHERE j.ponudba_id = o.id)))
    OR EXISTS (
      SELECT 1
      FROM public.povprasevanja p
      LEFT JOIN public.profiles u ON u.id = p.narocnik_id
      JOIN public.retention_holds h ON h.released_at IS NULL
        AND (h.inquiry_id = p.id OR h.email IN (lower(p.stranka_email), lower(u.email)))
      WHERE p.id = p_id);
$$;

-- A guest inquiry stays one after the guest opens an account (privacy_policy_at is set only for guests)
CREATE OR REPLACE FUNCTION public.inquiry_retention_due(p_ids uuid[] DEFAULT NULL)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id
  FROM public.povprasevanja p
  WHERE (p_ids IS NULL OR p.id = ANY (p_ids))
    AND p.status = 'preklicano'
    AND (p.narocnik_id IS NULL OR p.privacy_policy_at IS NOT NULL)
    AND p.cancelled_at < now() - CASE
      WHEN EXISTS (SELECT 1 FROM public.ponudbe o WHERE o.povprasevanje_id = p.id) THEN interval '180 days'
      ELSE interval '90 days'
    END
    AND NOT public.inquiry_must_stay(p.id);
$$;

CREATE OR REPLACE FUNCTION public.run_inquiry_retention(p_delete boolean DEFAULT false, p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inquiries uuid[];
  v_offers uuid[];
  v_notifications uuid[];
  v_emails uuid[];
  v_unlinked uuid[];
  v_report jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(7201);

  v_inquiries := ARRAY(
    SELECT p.id FROM public.povprasevanja p
    WHERE p.id IN (SELECT public.inquiry_retention_due())
    ORDER BY p.cancelled_at
    LIMIT LEAST(GREATEST(p_limit, 0), 50)
    FOR UPDATE SKIP LOCKED
  );
  v_offers := ARRAY(SELECT o.id FROM public.ponudbe o WHERE o.povprasevanje_id = ANY (v_inquiries) FOR UPDATE SKIP LOCKED);

  -- Locked now, so nothing new can be attached. Check again for what was saved before the lock;
  -- an inquiry with an offer that somebody is changing waits for the next run.
  v_inquiries := ARRAY(
    SELECT d.id FROM public.inquiry_retention_due(v_inquiries) AS d(id)
    WHERE NOT EXISTS (SELECT 1 FROM public.ponudbe o WHERE o.povprasevanje_id = d.id AND o.id <> ALL (v_offers))
  );
  v_offers := ARRAY(SELECT o.id FROM public.ponudbe o WHERE o.povprasevanje_id = ANY (v_inquiries));

  v_notifications := ARRAY(
    SELECT n.id FROM public.notifications n
    WHERE EXISTS (
      SELECT 1 FROM unnest(v_inquiries || v_offers) AS gone(id)
      WHERE strpos(concat(n.data::text, ' ', n.action_url), gone.id::text) > 0)
  );

  v_emails := ARRAY(SELECT l.id FROM public.email_logs l WHERE l.inquiry_id = ANY (v_inquiries));

  -- Logs that cannot be tied to an inquiry: kept while the address has an account, another inquiry or a hold
  v_unlinked := ARRAY(
    SELECT l.id FROM public.email_logs l
    WHERE l.inquiry_id IS NULL
      AND l.created_at < now() - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM public.profiles u WHERE lower(u.email) = lower(l.email))
      AND NOT EXISTS (
        SELECT 1 FROM public.povprasevanja p
        WHERE lower(p.stranka_email) = lower(l.email) AND p.id <> ALL (v_inquiries))
      AND NOT EXISTS (
        SELECT 1 FROM public.retention_holds h WHERE h.email = lower(l.email) AND h.released_at IS NULL)
  );

  v_report := jsonb_build_object(
    'inquiries', cardinality(v_inquiries),
    'offers', cardinality(v_offers),
    'messages', (SELECT count(*) FROM public.sporocila m WHERE m.povprasevanje_id = ANY (v_inquiries)),
    'attachments', (SELECT COALESCE(sum(cardinality(p.attachments)), 0)
                    FROM public.povprasevanja p WHERE p.id = ANY (v_inquiries)),
    'notifications', cardinality(v_notifications),
    'emailLogs', cardinality(v_emails),
    'unlinkedEmailLogs', cardinality(v_unlinked)
  );

  IF p_delete IS TRUE THEN
    DELETE FROM public.notifications WHERE id = ANY (v_notifications);
    -- These do not go with the inquiry on their own
    DELETE FROM public.notification_logs WHERE request_id = ANY (v_inquiries);
    DELETE FROM public.matching_logs WHERE request_id = ANY (v_inquiries::text[]);
    DELETE FROM public.agent_quote_drafts WHERE povprasevanje_id = ANY (v_inquiries);
    DELETE FROM public.materials_lists WHERE povprasevanje_id = ANY (v_inquiries);
    DELETE FROM public.agent_material_lists WHERE povprasevanje_id = ANY (v_inquiries);
    -- Offers, messages, email logs and the rest go by ON DELETE CASCADE
    DELETE FROM public.povprasevanja WHERE id = ANY (v_inquiries);
    DELETE FROM public.email_logs WHERE id = ANY (v_unlinked);
  END IF;

  RETURN v_report;
END $$;

-- As before, but without files on hold
CREATE OR REPLACE FUNCTION public.unused_inquiry_files(p_limit integer DEFAULT 100)
RETURNS TABLE (name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH used AS (
    SELECT unnest(attachments) AS url FROM public.povprasevanja
    UNION ALL SELECT unnest(attachments) FROM public.ponudbe
    UNION ALL SELECT unnest(attachments) FROM public.sporocila
  )
  SELECT f.name
  FROM storage.objects f
  WHERE f.bucket_id = 'inquiry-attachments'
    AND f.created_at < now() - interval '7 days'
    AND NOT EXISTS (SELECT 1 FROM used WHERE strpos(used.url, split_part(f.name, '.', 1)) > 0)
    AND NOT EXISTS (SELECT 1 FROM public.retention_holds h WHERE h.file_name = f.name AND h.released_at IS NULL)
  ORDER BY f.created_at
  LIMIT LEAST(GREATEST(p_limit, 0), 100);
$$;

-- Same files, reserved for removal. The caller removes them through the Storage API and then releases them.
CREATE OR REPLACE FUNCTION public.claim_unused_inquiry_files(p_limit integer DEFAULT 100)
RETURNS TABLE (name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(7202);
  RETURN QUERY
    INSERT INTO public.retention_file_claims AS c (name)
    SELECT u.name FROM public.unused_inquiry_files(p_limit) u
    ON CONFLICT ON CONSTRAINT retention_file_claims_pkey DO UPDATE SET claimed_at = now()
      -- Another run is still removing this file; its release must not free ours
      WHERE c.claimed_at <= now() - interval '10 minutes'
    RETURNING c.name;
END $$;

CREATE OR REPLACE FUNCTION public.release_inquiry_file_claims(p_names text[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM public.retention_file_claims WHERE name = ANY (p_names);
$$;

-- Refuses an attachment that is being removed at this moment. A claim left by a crashed job counts for 10 minutes.
CREATE OR REPLACE FUNCTION public.guard_claimed_attachments()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(7202);
  IF EXISTS (
    SELECT 1 FROM public.retention_file_claims c, unnest(NEW.attachments) AS a(url)
    WHERE c.claimed_at > now() - interval '10 minutes' AND strpos(a.url, split_part(c.name, '.', 1)) > 0
  ) THEN
    RAISE EXCEPTION 'Attachment has expired, upload it again';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['povprasevanja', 'ponudbe', 'sporocila'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_guard_claimed_attachments ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_guard_claimed_attachments BEFORE INSERT OR UPDATE OF attachments ON public.%I
      FOR EACH ROW WHEN (cardinality(NEW.attachments) > 0) EXECUTE FUNCTION public.guard_claimed_attachments()', t);
  END LOOP;
END $$;

-- Certificates of craftsmen whose profile no longer exists. Empty while the bucket does not exist.
CREATE OR REPLACE FUNCTION public.orphaned_certificates(p_limit integer DEFAULT 100)
RETURNS TABLE (name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.name
  FROM storage.objects f
  WHERE f.bucket_id = 'certificates'
    AND NOT EXISTS (SELECT 1 FROM public.obrtnik_profiles o WHERE o.id::text = split_part(f.name, '/', 1))
    AND NOT EXISTS (
      SELECT 1 FROM public.retention_holds h
      WHERE h.craftsman_id::text = split_part(f.name, '/', 1) AND h.released_at IS NULL)
  ORDER BY f.created_at
  LIMIT LEAST(GREATEST(p_limit, 0), 100);
$$;

-- Open inquiries whose 30 days (from submission or the last extension) are over in 7 days or less
CREATE OR REPLACE FUNCTION public.inquiries_to_notify(p_limit integer DEFAULT 50)
RETURNS TABLE (inquiry_id uuid, title text, email text, counted_from timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id, p.title, COALESCE(NULLIF(p.stranka_email, ''), u.email), GREATEST(p.created_at, x.extended_at)
  FROM public.povprasevanja p
  LEFT JOIN public.inquiry_expiry x ON x.inquiry_id = p.id
  LEFT JOIN public.profiles u ON u.id = p.narocnik_id
  WHERE p.status = 'odprto'
    AND GREATEST(p.created_at, x.extended_at) < now() - interval '23 days'
    AND (x.notice_at IS NULL OR x.notice_at < GREATEST(p.created_at, x.extended_at))
    AND COALESCE(NULLIF(p.stranka_email, ''), u.email) IS NOT NULL
    AND NOT public.inquiry_must_stay(p.id)
  ORDER BY p.created_at
  LIMIT LEAST(GREATEST(p_limit, 0), 50);
$$;

CREATE OR REPLACE FUNCTION public.record_expiry_notice(p_inquiry_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.inquiry_expiry (inquiry_id, notice_at) VALUES (p_inquiry_id, now())
  ON CONFLICT (inquiry_id) DO UPDATE SET notice_at = now();
$$;

-- 30 more days. False when the inquiry is no longer open.
CREATE OR REPLACE FUNCTION public.extend_inquiry(p_inquiry_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.povprasevanja WHERE id = p_inquiry_id AND status = 'odprto' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.inquiry_expiry (inquiry_id, extended_at) VALUES (p_inquiry_id, now())
  ON CONFLICT (inquiry_id) DO UPDATE SET extended_at = now();
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.inquiry_expired(p_ids uuid[] DEFAULT NULL)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id
  FROM public.povprasevanja p
  JOIN public.inquiry_expiry x ON x.inquiry_id = p.id
  WHERE (p_ids IS NULL OR p.id = ANY (p_ids))
    AND p.status = 'odprto'
    AND GREATEST(p.created_at, x.extended_at) < now() - interval '30 days'
    AND x.notice_at >= GREATEST(p.created_at, x.extended_at)
    AND x.notice_at < now() - interval '7 days'
    AND NOT public.inquiry_must_stay(p.id);
$$;

-- Runs daily (pg_cron job expire-povprasevanja). No notice, no cancellation.
CREATE OR REPLACE FUNCTION public.check_expired_povprasevanja()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ids uuid[];
  v_offers uuid[];
BEGIN
  PERFORM pg_advisory_xact_lock(7201);
  v_ids := ARRAY(
    SELECT p.id FROM public.povprasevanja p WHERE p.id IN (SELECT public.inquiry_expired()) FOR UPDATE SKIP LOCKED);
  v_offers := ARRAY(SELECT o.id FROM public.ponudbe o WHERE o.povprasevanje_id = ANY (v_ids) FOR UPDATE SKIP LOCKED);
  -- Check again: an extension or an accepted offer may have been saved before the lock
  UPDATE public.povprasevanja p SET status = 'preklicano'
  WHERE p.id IN (SELECT public.inquiry_expired(v_ids))
    AND NOT EXISTS (SELECT 1 FROM public.ponudbe o WHERE o.povprasevanje_id = p.id AND o.id <> ALL (v_offers));
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
      'guard_retention_hold', 'inquiry_must_stay', 'inquiry_retention_due', 'run_inquiry_retention',
      'unused_inquiry_files', 'claim_unused_inquiry_files', 'release_inquiry_file_claims', 'guard_claimed_attachments',
      'orphaned_certificates', 'inquiries_to_notify', 'record_expiry_notice', 'extend_inquiry', 'inquiry_expired',
      'check_expired_povprasevanja')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
