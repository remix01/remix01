-- A craftsman may show a business phone number on the public profile. Off until the craftsman turns it on.
-- Every choice is a new row, so it stays known what was chosen, when and under which text.
-- Nothing is copied from profiles.phone and no choice is recorded for the past.
CREATE TABLE IF NOT EXISTS public.public_phone_choices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  craftsman_id uuid NOT NULL REFERENCES public.obrtnik_profiles(id) ON DELETE CASCADE,
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),  -- NULL: not shown
  text_version text NOT NULL CHECK (length(text_version) BETWEEN 1 AND 40),
  chosen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_public_phone_choices_latest ON public.public_phone_choices (craftsman_id, id DESC);

-- Craftsmen read their own rows. Rows are written only by set_public_phone().
ALTER TABLE public.public_phone_choices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.public_phone_choices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.public_phone_choices TO authenticated;
GRANT SELECT ON public.public_phone_choices TO service_role;
DROP POLICY IF EXISTS "Craftsman reads own choices" ON public.public_phone_choices;
CREATE POLICY "Craftsman reads own choices" ON public.public_phone_choices
  FOR SELECT TO authenticated USING (craftsman_id = (SELECT auth.uid()));

-- The signed-in craftsman shows a number, or hides it with NULL
CREATE OR REPLACE FUNCTION public.set_public_phone(p_phone text, p_text_version text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid := auth.uid();
  v_current text;
BEGIN
  -- The lock puts two clicks of the same craftsman in order
  PERFORM 1 FROM public.obrtnik_profiles WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only for craftsmen' USING ERRCODE = '42501';
  END IF;
  SELECT c.phone INTO v_current FROM public.public_phone_choices c
    WHERE c.craftsman_id = v_id ORDER BY c.id DESC LIMIT 1;
  IF v_current IS DISTINCT FROM p_phone THEN
    INSERT INTO public.public_phone_choices (craftsman_id, phone, text_version) VALUES (v_id, p_phone, p_text_version);
  END IF;
END $$;

-- The number for the public profile of a verified craftsman: the last choice, or nothing
CREATE OR REPLACE FUNCTION public.public_phone(p_craftsman_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.phone
  FROM public.public_phone_choices c
  JOIN public.obrtnik_profiles o ON o.id = c.craftsman_id AND o.is_verified
  WHERE c.craftsman_id = p_craftsman_id
  ORDER BY c.id DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.set_public_phone(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_public_phone(text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.public_phone(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_phone(uuid) TO anon, authenticated, service_role;
