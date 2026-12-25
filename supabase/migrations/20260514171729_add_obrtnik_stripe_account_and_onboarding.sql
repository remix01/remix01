-- Add stripe_account_id to obrtnik_profiles for Stripe Connect payouts
ALTER TABLE public.obrtnik_profiles 
ADD COLUMN IF NOT EXISTS stripe_account_id text;

-- Add unique constraint (one Stripe account per obrtnik)
ALTER TABLE public.obrtnik_profiles
DROP CONSTRAINT IF EXISTS obrtnik_profiles_stripe_account_id_unique;

ALTER TABLE public.obrtnik_profiles
ADD CONSTRAINT obrtnik_profiles_stripe_account_id_unique 
UNIQUE (stripe_account_id);

-- Add onboarding status flag
ALTER TABLE public.obrtnik_profiles
ADD COLUMN IF NOT EXISTS stripe_onboarding_complete boolean DEFAULT false;

-- Add comments
COMMENT ON COLUMN public.obrtnik_profiles.stripe_account_id IS 
'Stripe Connect account ID for receiving payouts (e.g., acct_xxxxx)';

COMMENT ON COLUMN public.obrtnik_profiles.stripe_onboarding_complete IS 
'Whether craftsman completed Stripe Connect onboarding and can receive payouts';

-- Create index for lookups
CREATE INDEX IF NOT EXISTS idx_obrtnik_profiles_stripe_account 
ON public.obrtnik_profiles(stripe_account_id) 
WHERE stripe_account_id IS NOT NULL;

-- Migrate existing data from partners table
UPDATE obrtnik_profiles o
SET 
  stripe_account_id = p.stripe_account_id,
  stripe_onboarding_complete = COALESCE(p.stripe_onboarding_complete, false)
FROM partners p
WHERE p.new_profile_id = o.id
  AND p.stripe_account_id IS NOT NULL;;
