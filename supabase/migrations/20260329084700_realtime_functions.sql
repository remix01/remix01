-- Realtime helper functions for LiftGO
-- Must be created before policies that reference them

CREATE OR REPLACE FUNCTION realtime.liftgo_is_participant(p_id uuid, uid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- Return false if tables don't exist yet (during initial migration)
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'povprasevanja') THEN
    RETURN false;
  END IF;
  
  RETURN EXISTS (SELECT 1 FROM public.povprasevanja WHERE id = p_id AND narocnik_id = uid)
      OR EXISTS (SELECT 1 FROM public.ponudbe WHERE povprasevanje_id = p_id AND obrtnik_id = uid);
END;
$$;
