-- The lead-response-sla cron reads and sets this flag so that each contractor
-- gets one deadline warning per lead. NOT NULL matters: the cron filters with
-- <> true, which would skip NULL rows.
ALTER TABLE public.lead_assignments
  ADD COLUMN IF NOT EXISTS notified_deadline_warning BOOLEAN NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';
