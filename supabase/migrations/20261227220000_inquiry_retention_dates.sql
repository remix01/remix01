-- Groundwork for deleting inquiries by the deadlines in the privacy policy. Deletes no inquiry.

-- 1. When an inquiry was cancelled. updated_at will not do: any later change moves it.
--    User sessions cannot read the column (povprasevanja is readable by listed columns only),
--    and the trigger overrules any value they send.
ALTER TABLE public.povprasevanja ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- Inquiries cancelled so far: their last change is the closest known date and never too early.
-- Triggers are off so that this neither moves updated_at nor announces a change to users.
DO $$
BEGIN
  ALTER TABLE public.povprasevanja DISABLE TRIGGER USER;
  UPDATE public.povprasevanja
  SET cancelled_at = COALESCE(updated_at, now())
  WHERE status = 'preklicano' AND cancelled_at IS NULL;
  ALTER TABLE public.povprasevanja ENABLE TRIGGER USER;
END $$;

CREATE OR REPLACE FUNCTION public.set_inquiry_cancelled_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'preklicano' THEN
    NEW.cancelled_at := NULL;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'preklicano' THEN
    NEW.cancelled_at := OLD.cancelled_at;
  ELSE
    NEW.cancelled_at := now();
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_povprasevanja_cancelled_at ON public.povprasevanja;
CREATE TRIGGER trg_povprasevanja_cancelled_at
  BEFORE INSERT OR UPDATE ON public.povprasevanja
  FOR EACH ROW EXECUTE FUNCTION public.set_inquiry_cancelled_at();

-- 2. Which inquiry an email log belongs to. The log goes when the inquiry goes.
ALTER TABLE public.email_logs
  ADD COLUMN IF NOT EXISTS inquiry_id uuid REFERENCES public.povprasevanja(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS email_logs_inquiry_id_idx
  ON public.email_logs (inquiry_id) WHERE inquiry_id IS NOT NULL;

UPDATE public.email_logs l
SET inquiry_id = p.id
FROM public.povprasevanja p
WHERE l.inquiry_id IS NULL AND l.metadata->>'inquiryId' = p.id::text;

-- 3. The weekly clean-up of read notifications failed on every run: the column is "read", not "is_read".
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'cleanup-old-notifications',
      '0 4 * * 1',
      $job$DELETE FROM public.notifications WHERE created_at < now() - INTERVAL '90 days' AND read = true$job$
    );
  END IF;
END $$;
