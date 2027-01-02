-- A craftsman writes business_name directly through RLS, and no limit applied to it. The AI prompts cut it
-- themselves (clip), so this is a second layer: it also keeps very long names off public pages and out of e-mails.
-- NOT applied automatically. Names in the public register are at most 300 characters, as in external_providers.
--
-- Before: this must return 0, because NOT VALID still refuses every later update of a row that is too long:
--   SELECT count(*) FROM public.obrtnik_profiles WHERE char_length(business_name) > 300;
-- After: ALTER TABLE public.obrtnik_profiles VALIDATE CONSTRAINT obrtnik_profiles_business_name_length;
-- Undo:  ALTER TABLE public.obrtnik_profiles DROP CONSTRAINT obrtnik_profiles_business_name_length;

ALTER TABLE public.obrtnik_profiles
  ADD CONSTRAINT obrtnik_profiles_business_name_length
  CHECK (char_length(business_name) <= 300) NOT VALID;
