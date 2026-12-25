-- Add status column to payouts table for Stripe payment tracking
-- This was incorrectly removed but is needed for commission/payment flow

ALTER TABLE public.payouts 
ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';

-- Add check constraint for valid status values
ALTER TABLE public.payouts
DROP CONSTRAINT IF EXISTS payouts_status_check;

ALTER TABLE public.payouts
ADD CONSTRAINT payouts_status_check 
CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'reversed'));

-- Add comment explaining the column
COMMENT ON COLUMN public.payouts.status IS 
'Payment status tracking for Stripe transfers: pending (created), processing (transfer initiated), completed (funds transferred), failed (transfer failed), reversed (refunded/disputed)';

-- Create indexes for efficient status queries
CREATE INDEX IF NOT EXISTS idx_payouts_status ON public.payouts(status);
CREATE INDEX IF NOT EXISTS idx_payouts_status_created_at ON public.payouts(status, created_at);;
