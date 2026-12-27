-- Four categories duplicate another one. They are switched off, not deleted:
-- to undo, set is_active = true. Keep in step with lib/categories/retired.ts.
--
-- Links of craftsmen are copied, so the old link stays and undoing loses nothing.
-- Where the replacement category does not exist, nothing changes.
-- One block, so that either everything happens or nothing does.

DO $$
DECLARE
  pair record;
BEGIN
  FOR pair IN
    SELECT old.id AS old_id, kept.id AS kept_id
    FROM (VALUES
      ('streha', 'stresna-dela'),
      ('selitve', 'selitev'),
      ('ogrevanje', 'ogrevanje-klima'),
      ('klimatizacija', 'ogrevanje-klima')
    ) AS merged (old_slug, kept_slug)
    JOIN public.categories old ON old.slug = merged.old_slug
    JOIN public.categories kept ON kept.slug = merged.kept_slug AND kept.is_active
  LOOP
    INSERT INTO public.obrtnik_categories (obrtnik_id, category_id)
    SELECT obrtnik_id, pair.kept_id
    FROM public.obrtnik_categories
    WHERE category_id = pair.old_id
    ON CONFLICT DO NOTHING;

    -- None on 27 December 2026; this covers any that arrive before the migration runs.
    UPDATE public.povprasevanja SET category_id = pair.kept_id WHERE category_id = pair.old_id;

    UPDATE public.categories SET is_active = false WHERE id = pair.old_id;
  END LOOP;
END
$$;
