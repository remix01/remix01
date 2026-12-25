-- commission_logs already existed in production with a reduced schema, so the
-- CREATE TABLE IF NOT EXISTS in 2026032001_commission_tracking.sql was a no-op.
-- Add the columns the application reads and writes. Additive and idempotent.

ALTER TABLE public.commission_logs
  ADD COLUMN IF NOT EXISTS escrow_id          UUID REFERENCES public.escrow_transactions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS commission_rate    NUMERIC(5,4),
  ADD COLUMN IF NOT EXISTS stripe_transfer_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_account_id  TEXT,
  ADD COLUMN IF NOT EXISTS completed_at       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS captured_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS transferred_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS failed_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS transfer_attempts  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error         TEXT,
  ADD COLUMN IF NOT EXISTS last_attempted_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS notes              TEXT,
  ADD COLUMN IF NOT EXISTS total_amount       NUMERIC(10,2) GENERATED ALWAYS AS (gross_amount_cents::numeric / 100) STORED,
  ADD COLUMN IF NOT EXISTS commission_amount  NUMERIC(10,2) GENERATED ALWAYS AS (commission_cents::numeric / 100) STORED,
  ADD COLUMN IF NOT EXISTS payout_amount      NUMERIC(10,2) GENERATED ALWAYS AS (partner_payout_cents::numeric / 100) STORED;

CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_stripe_transfer_unique
  ON public.commission_logs(stripe_transfer_id);

-- One commission per escrow. Includes 'failed' so that a failed transfer
-- cannot be paid again through a second log for the same escrow.
CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_escrow_unique
  ON public.commission_logs(escrow_id)
  WHERE status IN ('earned', 'transferred', 'failed', 'refunded');

NOTIFY pgrst, 'reload schema';
