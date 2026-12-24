ALTER TABLE public.obrtnik_profiles
  ADD COLUMN IF NOT EXISTS certificate_urls TEXT[] DEFAULT '{}';;
