-- True while an inquiry sits in the catch-all category because its service was not
-- recognised. An administrator assigns the right category, which sets it back to false.
ALTER TABLE public.povprasevanja
  ADD COLUMN IF NOT EXISTS category_auto_assigned boolean NOT NULL DEFAULT false;
