-- One referral per referred person, with its points in the same row.
-- POST /api/referrals/submit and the craftsman sign-up both write here. The unique constraint decides
-- between simultaneous requests, so a referral can never be counted twice.
-- Additive: changes and deletes no rows. Stops if the table already holds duplicates.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.referrals
  ADD COLUMN IF NOT EXISTS points_awarded integer NOT NULL DEFAULT 0;

ALTER TABLE public.referrals
  ADD CONSTRAINT referrals_referred_id_key UNIQUE (referred_id),
  ADD CONSTRAINT referrals_not_self CHECK (referrer_id <> referred_id),
  ADD CONSTRAINT referrals_points_not_negative CHECK (points_awarded >= 0);
