-- The status broadcast goes to everyone with an offer on the inquiry. Send only the columns
-- user sessions may read (lib/dal/inquiry-columns.ts); the payload keeps its shape.
CREATE OR REPLACE FUNCTION public.inquiry_broadcast_row(p_row public.povprasevanja)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT CASE WHEN p_row.id IS NULL THEN NULL ELSE jsonb_build_object(
    'id', p_row.id, 'narocnik_id', p_row.narocnik_id, 'obrtnik_id', p_row.obrtnik_id,
    'category_id', p_row.category_id, 'kategorija', p_row.kategorija, 'title', p_row.title,
    'description', p_row.description, 'location_city', p_row.location_city,
    'location_region', p_row.location_region, 'urgency', p_row.urgency,
    'preferred_date_from', p_row.preferred_date_from, 'preferred_date_to', p_row.preferred_date_to,
    'budget_min', p_row.budget_min, 'budget_max', p_row.budget_max, 'status', p_row.status,
    'created_at', p_row.created_at, 'updated_at', p_row.updated_at
  ) END;
$$;
REVOKE ALL ON FUNCTION public.inquiry_broadcast_row(public.povprasevanja) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tr_broadcast_povprasevanje()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF (TG_OP = 'INSERT') OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    PERFORM realtime.send(
      jsonb_build_object(
        'old_record', CASE WHEN TG_OP = 'UPDATE' THEN public.inquiry_broadcast_row(OLD) END,
        'record', public.inquiry_broadcast_row(NEW),
        'operation', TG_OP, 'table', TG_TABLE_NAME, 'schema', TG_TABLE_SCHEMA
      ),
      TG_OP::text,
      'povp:' || NEW.id::text || ':updates'
    );
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $function$;
