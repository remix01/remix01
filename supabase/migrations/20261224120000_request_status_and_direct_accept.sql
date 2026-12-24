-- Follow-up to 20261224_customer_flow_and_access_fixes.sql, for databases that
-- already ran it.

-- Every status in lib/state/povprasevanja-status.ts must be storable
ALTER TABLE public.povprasevanja DROP CONSTRAINT IF EXISTS povprasevanja_status_check;
ALTER TABLE public.povprasevanja ADD CONSTRAINT povprasevanja_status_check
  CHECK (status IN (
    'odprto', 'dodeljeno', 'v_teku', 'v_izvedbi', 'zakljuceno',
    'ocenjeno', 'sporno', 'preklicano', 'arhivirano'
  ));

-- A direct request can only be accepted for the craftsman it is assigned to
CREATE OR REPLACE FUNCTION public.accept_ponudba(
  p_ponudba_id uuid,
  p_povprasevanje_id uuid,
  p_narocnik_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_obrtnik_id uuid;
  v_owner_id uuid;
  v_pov_status text;
  v_assigned_id uuid;
  v_ponudba_status text;
BEGIN
  -- NULL-safe: a caller without a session must not pass
  IF auth.uid() IS NULL OR p_narocnik_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Nimate dostopa do tega povpraševanja' USING ERRCODE = '42501';
  END IF;

  -- The row lock stops two offers being accepted at the same time
  SELECT narocnik_id, status, obrtnik_id INTO v_owner_id, v_pov_status, v_assigned_id
  FROM povprasevanja
  WHERE id = p_povprasevanje_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Povpraševanje ni najdeno';
  END IF;

  IF v_owner_id IS DISTINCT FROM p_narocnik_id THEN
    RAISE EXCEPTION 'Nimate dostopa do tega povpraševanja' USING ERRCODE = '42501';
  END IF;

  IF v_pov_status NOT IN ('odprto', 'dodeljeno') THEN
    RAISE EXCEPTION 'Povpraševanje ne dovoljuje sprejema ponudbe v trenutnem stanju';
  END IF;

  SELECT obrtnik_id, status INTO v_obrtnik_id, v_ponudba_status
  FROM ponudbe
  WHERE id = p_ponudba_id AND povprasevanje_id = p_povprasevanje_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ponudba ni najdena ali ne pripada temu povpraševanju';
  END IF;

  IF v_ponudba_status IS DISTINCT FROM 'poslana' THEN
    RAISE EXCEPTION 'Te ponudbe ni več mogoče sprejeti';
  END IF;

  -- Offers sent before a direct assignment must not override the assigned craftsman
  IF v_pov_status = 'dodeljeno' AND v_obrtnik_id IS DISTINCT FROM v_assigned_id THEN
    RAISE EXCEPTION 'Povpraševanje je dodeljeno drugemu mojstru';
  END IF;

  UPDATE ponudbe SET status = 'sprejeta', accepted_at = now()
  WHERE id = p_ponudba_id;

  UPDATE ponudbe SET status = 'zavrnjena'
  WHERE povprasevanje_id = p_povprasevanje_id
    AND id <> p_ponudba_id
    AND status = 'poslana';

  UPDATE povprasevanja SET status = 'v_teku', obrtnik_id = v_obrtnik_id
  WHERE id = p_povprasevanje_id;

  RETURN v_obrtnik_id;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_ponudba(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_ponudba(uuid, uuid, uuid) TO authenticated, service_role;
