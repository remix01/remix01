-- Removes the points of referrals. Run by hand, after the application no longer uses them.
ALTER TABLE public.referrals
  DROP CONSTRAINT IF EXISTS referrals_points_not_negative,
  DROP CONSTRAINT IF EXISTS referrals_not_self,
  DROP CONSTRAINT IF EXISTS referrals_referred_id_key,
  DROP COLUMN IF EXISTS points_awarded;
