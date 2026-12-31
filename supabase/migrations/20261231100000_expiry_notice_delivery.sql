-- An open inquiry was cancelled 7 days after Resend had accepted the notice, also when the notice
-- bounced and the customer never got it. Now the 7 days start when the delivery is confirmed by the
-- webhook. No confirmation, no cancellation.
ALTER TABLE public.email_logs
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS bounced_at timestamptz;
ALTER TABLE public.inquiry_expiry ADD COLUMN IF NOT EXISTS notice_email_id text;

-- The default keeps the previous version of the application working; its notices cancel nothing.
DROP FUNCTION IF EXISTS public.record_expiry_notice(uuid);
CREATE OR REPLACE FUNCTION public.record_expiry_notice(p_inquiry_id uuid, p_email_id text DEFAULT NULL)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.inquiry_expiry (inquiry_id, notice_at, notice_email_id) VALUES (p_inquiry_id, now(), p_email_id)
  ON CONFLICT (inquiry_id) DO UPDATE SET notice_at = now(), notice_email_id = EXCLUDED.notice_email_id;
$$;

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
  JOIN public.email_logs l ON l.resend_email_id = x.notice_email_id
  WHERE (p_ids IS NULL OR p.id = ANY (p_ids))
    AND p.status = 'odprto'
    AND GREATEST(p.created_at, x.extended_at) < now() - interval '30 days'
    AND x.notice_at >= GREATEST(p.created_at, x.extended_at)
    AND l.delivered_at < now() - interval '7 days'
    AND l.bounced_at IS NULL  -- a mail server can reject it also after accepting it
    AND NOT public.inquiry_must_stay(p.id);
$$;

REVOKE ALL ON FUNCTION public.record_expiry_notice(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_expiry_notice(uuid, text) TO service_role;
