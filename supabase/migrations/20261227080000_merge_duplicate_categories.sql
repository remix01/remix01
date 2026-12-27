-- Four categories duplicate another one. They are switched off, not deleted:
-- to undo, set is_active = true. Keep in step with lib/categories/retired.ts.
--
-- Links of craftsmen are copied, so the old link stays and undoing loses nothing.
-- Where the replacement category does not exist, nothing changes.

CREATE TEMP TABLE merged_categories ON COMMIT DROP AS
SELECT old.id AS old_id, kept.id AS kept_id
FROM (VALUES
  ('streha', 'stresna-dela'),
  ('selitve', 'selitev'),
  ('ogrevanje', 'ogrevanje-klima'),
  ('klimatizacija', 'ogrevanje-klima')
) AS pair (old_slug, kept_slug)
JOIN public.categories old ON old.slug = pair.old_slug
JOIN public.categories kept ON kept.slug = pair.kept_slug AND kept.is_active;

INSERT INTO public.obrtnik_categories (obrtnik_id, category_id)
SELECT DISTINCT link.obrtnik_id, merged.kept_id
FROM public.obrtnik_categories link
JOIN merged_categories merged ON merged.old_id = link.category_id
ON CONFLICT DO NOTHING;

-- None on 27 December 2026; this covers any that arrive before the migration runs.
UPDATE public.povprasevanja inquiry
SET category_id = merged.kept_id
FROM merged_categories merged
WHERE inquiry.category_id = merged.old_id;

UPDATE public.categories category
SET is_active = false
FROM merged_categories merged
WHERE category.id = merged.old_id;
