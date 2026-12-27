-- Which privacy policy was in force when a guest submitted an inquiry. Not proof that it was read:
-- the home form does not link to it. Null for older inquiries and those sent from an account. No IP address.
-- User sessions cannot read these columns: povprasevanja is readable by listed columns only.
ALTER TABLE public.povprasevanja
  ADD COLUMN IF NOT EXISTS privacy_policy_at timestamptz,
  ADD COLUMN IF NOT EXISTS privacy_policy_version text,
  ADD COLUMN IF NOT EXISTS privacy_policy_hash text;
