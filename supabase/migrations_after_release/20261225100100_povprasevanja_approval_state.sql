-- Human-in-the-loop approval state for inquiries. Additive and idempotent.
-- NOT applied automatically: run manually before enabling CONCIERGE_APPROVAL_ENABLED.

ALTER TABLE public.povprasevanja
  ADD COLUMN IF NOT EXISTS approval_state text DEFAULT 'auto'
    CONSTRAINT povprasevanja_approval_state_check
    CHECK (approval_state IN ('auto', 'pending', 'approved', 'rejected'));

NOTIFY pgrst, 'reload schema';
