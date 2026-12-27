-- DEPLOY ORDER: apply only after the application release that reads povprasevanja by column
-- (lib/dal/inquiry-columns.ts) serves all traffic. The previous release uses select('*')
-- and would get "permission denied".
--
-- Row policies choose rows, not columns, so the columns are limited by grants.
REVOKE SELECT ON public.povprasevanja FROM anon, authenticated;
GRANT SELECT (
  id, narocnik_id, obrtnik_id, category_id, kategorija, title, description, location_city,
  location_region, urgency, preferred_date_from, preferred_date_to, budget_min, budget_max,
  status, created_at, updated_at
) ON public.povprasevanja TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
