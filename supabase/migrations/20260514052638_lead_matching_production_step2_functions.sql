-- 3. Function: mark lead as responded and decrement active_lead_count
CREATE OR REPLACE FUNCTION public.mark_lead_responded(
  p_povprasevanje_id UUID,
  p_obrtnik_id UUID
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.lead_assignments
  SET status = 'responded', responded_at = now()
  WHERE povprasevanje_id = p_povprasevanje_id
    AND obrtnik_id = p_obrtnik_id
    AND status = 'pending';

  UPDATE public.obrtnik_profiles
  SET active_lead_count = GREATEST(0, active_lead_count - 1)
  WHERE id = p_obrtnik_id;
END;
$$;

-- 4. Function: expire lead assignment and activate next ranked contractor
CREATE OR REPLACE FUNCTION public.expire_lead_assignment(
  p_assignment_id UUID
)
RETURNS TABLE(next_obrtnik_id UUID, next_rank INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pov_id UUID;
  v_obrtnik_id UUID;
  v_rank INTEGER;
  v_next RECORD;
BEGIN
  SELECT povprasevanje_id, obrtnik_id, rank
  INTO v_pov_id, v_obrtnik_id, v_rank
  FROM public.lead_assignments
  WHERE id = p_assignment_id AND status = 'pending';

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.lead_assignments
  SET status = 'expired'
  WHERE id = p_assignment_id;

  UPDATE public.obrtnik_profiles
  SET active_lead_count = GREATEST(0, active_lead_count - 1)
  WHERE id = v_obrtnik_id;

  SELECT la.id, la.obrtnik_id, la.rank
  INTO v_next
  FROM public.lead_assignments la
  WHERE la.povprasevanje_id = v_pov_id
    AND la.rank > v_rank
    AND la.status = 'skipped'
  ORDER BY la.rank ASC
  LIMIT 1;

  IF FOUND THEN
    UPDATE public.lead_assignments
    SET status = 'pending',
        assigned_at = now(),
        expires_at = now() + INTERVAL '4 hours'
    WHERE id = v_next.id;

    UPDATE public.obrtnik_profiles
    SET active_lead_count = active_lead_count + 1
    WHERE id = v_next.obrtnik_id;

    RETURN QUERY SELECT v_next.obrtnik_id, v_next.rank;
  END IF;
END;
$$;

-- 5. Helper: safely increment active_lead_count
CREATE OR REPLACE FUNCTION public.increment_active_leads(p_obrtnik_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.obrtnik_profiles
  SET active_lead_count = active_lead_count + 1
  WHERE id = p_obrtnik_id;
END;
$$;

-- 6. Trigger: auto-mark lead responded when contractor submits ponudba
CREATE OR REPLACE FUNCTION public.on_ponudba_created()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.mark_lead_responded(NEW.povprasevanje_id, NEW.obrtnik_id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ponudba_mark_lead_responded ON public.ponudbe;
CREATE TRIGGER trg_ponudba_mark_lead_responded
  AFTER INSERT ON public.ponudbe
  FOR EACH ROW
  EXECUTE FUNCTION public.on_ponudba_created();

GRANT EXECUTE ON FUNCTION public.mark_lead_responded TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.expire_lead_assignment TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_active_leads TO service_role;;
