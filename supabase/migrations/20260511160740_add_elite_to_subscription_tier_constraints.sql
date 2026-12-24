
ALTER TABLE profiles
  DROP CONSTRAINT profiles_subscription_tier_check,
  ADD CONSTRAINT profiles_subscription_tier_check
    CHECK (subscription_tier = ANY (ARRAY['start'::text, 'pro'::text, 'elite'::text]));

ALTER TABLE obrtnik_profiles
  DROP CONSTRAINT obrtnik_profiles_subscription_tier_check,
  ADD CONSTRAINT obrtnik_profiles_subscription_tier_check
    CHECK (subscription_tier = ANY (ARRAY['start'::text, 'pro'::text, 'elite'::text]));
