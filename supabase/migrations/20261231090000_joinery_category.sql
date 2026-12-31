-- Joinery (doors, windows, built-in wardrobes, kitchens). Carpentry is roof and timber
-- structures; the furniture service repairs. Neither covers it.
--
-- Added switched off: no visitor sees it and no inquiry gets it until an administrator
-- presses Activate at /admin/categories. Pressing it again undoes that.
-- An existing row with this name or slug stays as it is.
INSERT INTO public.categories (name, slug, icon_name, description, is_active, sort_order)
VALUES (
  'Mizarstvo', 'mizarstvo', 'Ruler',
  'Pohištvo po meri, vgradne omare, kuhinje ter lesena vrata in okna: izdelava, montaža in popravila.',
  false, 11
)
ON CONFLICT DO NOTHING;
