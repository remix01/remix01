ALTER TABLE public.lead_assignments
  ADD COLUMN IF NOT EXISTS notified_deadline_warning BOOLEAN NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';;
