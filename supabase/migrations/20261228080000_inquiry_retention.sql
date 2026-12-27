-- Deletion of guest inquiries by the deadlines in the privacy policy. Called daily by
-- /api/cron/data-retention; without p_delete it only counts, using the same selection.

-- A guest inquiry stays one after the guest opens an account (privacy_policy_at is set only for
-- guests). Never touched: inquiries that are not cancelled, and any sign of payment or done work.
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
  v_inquiries := ARRAY(
    SELECT p.id
    FROM public.povprasevanja p
    WHERE p.status = 'preklicano'
      AND (p.narocnik_id IS NULL OR p.privacy_policy_at IS NOT NULL)
      AND p.cancelled_at < now() - CASE
        WHEN EXISTS (SELECT 1 FROM public.ponudbe o WHERE o.povprasevanje_id = p.id) THEN interval '180 days'
        ELSE interval '90 days'
      END
      AND NOT EXISTS (SELECT 1 FROM public.escrow_transactions e WHERE e.inquiry_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.commission_logs c WHERE c.inquiry_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.job_reports j WHERE j.povprasevanje_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.agent_job_reports j WHERE j.povprasevanje_id = p.id)
      AND NOT EXISTS (
        SELECT 1 FROM public.ponudbe o
        WHERE o.povprasevanje_id = p.id
          AND (EXISTS (SELECT 1 FROM public.ocene r WHERE r.ponudba_id = o.id)
            OR EXISTS (SELECT 1 FROM public.escrow_transactions e WHERE e.ponudba_id = o.id)
            OR EXISTS (SELECT 1 FROM public.job_reports j WHERE j.ponudba_id = o.id)
            OR EXISTS (SELECT 1 FROM public.agent_job_reports j WHERE j.ponudba_id = o.id)))
    ORDER BY p.cancelled_at
    LIMIT LEAST(GREATEST(p_limit, 0), 50)
    FOR UPDATE SKIP LOCKED
  );

  v_offers := ARRAY(SELECT o.id FROM public.ponudbe o WHERE o.povprasevanje_id = ANY (v_inquiries));

  v_notifications := ARRAY(
    SELECT n.id FROM public.notifications n
    WHERE EXISTS (
      SELECT 1 FROM unnest(v_inquiries || v_offers) AS gone(id)
      WHERE strpos(concat(n.data::text, ' ', n.action_url), gone.id::text) > 0)
  );

  v_emails := ARRAY(SELECT l.id FROM public.email_logs l WHERE l.inquiry_id = ANY (v_inquiries));

  -- Logs that cannot be tied to an inquiry: kept while the address has an account or another inquiry
  v_unlinked := ARRAY(
    SELECT l.id FROM public.email_logs l
    WHERE l.inquiry_id IS NULL
      AND l.created_at < now() - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM public.profiles u WHERE lower(u.email) = lower(l.email))
      AND NOT EXISTS (
        SELECT 1 FROM public.povprasevanja p
        WHERE lower(p.stranka_email) = lower(l.email) AND p.id <> ALL (v_inquiries))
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

-- Files in the inquiry-attachments bucket that no inquiry, offer or message refers to: uploads
-- never submitted and files of deleted inquiries. The caller removes them through the Storage API.
-- Compared without the extension, which a link may carry encoded.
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
  ORDER BY f.created_at
  LIMIT LEAST(GREATEST(p_limit, 0), 100);
$$;

REVOKE ALL ON FUNCTION public.run_inquiry_retention(boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unused_inquiry_files(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_inquiry_retention(boolean, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.unused_inquiry_files(integer) TO service_role;
