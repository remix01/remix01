-- 1. Contractor availability & matching fields on obrtnik_profiles
ALTER TABLE public.obrtnik_profiles
  ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_busy BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS service_radius_km INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS max_active_leads INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS active_lead_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_obrtnik_online ON public.obrtnik_profiles(is_online) WHERE is_online = true;
CREATE INDEX IF NOT EXISTS idx_obrtnik_busy ON public.obrtnik_profiles(is_busy);
CREATE INDEX IF NOT EXISTS idx_obrtnik_last_seen ON public.obrtnik_profiles(last_seen_at);

-- 2. Lead assignments table
CREATE TABLE IF NOT EXISTS public.lead_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  povprasevanje_id UUID NOT NULL REFERENCES public.povprasevanja(id) ON DELETE CASCADE,
  obrtnik_id UUID NOT NULL REFERENCES public.obrtnik_profiles(id) ON DELETE CASCADE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'responded', 'expired', 'declined', 'skipped')),
  responded_at TIMESTAMPTZ,
  rank INTEGER NOT NULL DEFAULT 1,
  score NUMERIC(5,2),
  notified_email BOOLEAN NOT NULL DEFAULT false,
  notified_push BOOLEAN NOT NULL DEFAULT false,
  UNIQUE(povprasevanje_id, obrtnik_id)
);

CREATE INDEX IF NOT EXISTS idx_lead_assignments_pov ON public.lead_assignments(povprasevanje_id);
CREATE INDEX IF NOT EXISTS idx_lead_assignments_obrtnik ON public.lead_assignments(obrtnik_id);
CREATE INDEX IF NOT EXISTS idx_lead_assignments_status_expires
  ON public.lead_assignments(status, expires_at)
  WHERE status = 'pending';

ALTER TABLE public.lead_assignments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admin full access to lead_assignments"
  ON public.lead_assignments FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role = 'admin'
    )
  );

CREATE POLICY "Obrtnik can view own lead_assignments"
  ON public.lead_assignments FOR SELECT
  TO authenticated
  USING (obrtnik_id = auth.uid());;
