ALTER TABLE public.obrtnik_profiles
  ADD COLUMN IF NOT EXISTS blocked_reason text,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;
