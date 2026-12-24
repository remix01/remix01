-- 0.2 Escrow schema used by lib/services/escrowSettlement.ts.
-- Production has an older escrow_transactions (hold_id, amount, type) with 0 rows,
-- so every escrow write of the application failed. Additive: old columns stay.
-- Apply BEFORE the application release.

ALTER TABLE public.escrow_transactions
  ADD COLUMN IF NOT EXISTS updated_at                  timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS inquiry_id                  uuid REFERENCES public.povprasevanja(id)    ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS ponudba_id                  uuid REFERENCES public.ponudbe(id)          ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS partner_id                  uuid REFERENCES public.obrtnik_profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS customer_email              text,
  ADD COLUMN IF NOT EXISTS amount_total_cents          integer CHECK (amount_total_cents > 0),
  ADD COLUMN IF NOT EXISTS commission_rate             numeric(5,4),
  ADD COLUMN IF NOT EXISTS commission_cents            integer CHECK (commission_cents >= 0),
  ADD COLUMN IF NOT EXISTS payout_cents                integer CHECK (payout_cents >= 0),
  ADD COLUMN IF NOT EXISTS stripe_refund_id            text,
  ADD COLUMN IF NOT EXISTS stripe_charge_id            text,
  ADD COLUMN IF NOT EXISTS stripe_capture_status       text,
  ADD COLUMN IF NOT EXISTS stripe_capture_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS stripe_release_status       text,
  ADD COLUMN IF NOT EXISTS stripe_release_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS paid_at                     timestamptz,
  ADD COLUMN IF NOT EXISTS released_at                 timestamptz,
  ADD COLUMN IF NOT EXISTS refunded_at                 timestamptz,
  ADD COLUMN IF NOT EXISTS release_due_at              timestamptz,
  ADD COLUMN IF NOT EXISTS description                 text,
  ADD COLUMN IF NOT EXISTS notes                       text,
  ADD COLUMN IF NOT EXISTS lock_version                integer NOT NULL DEFAULT 0;

-- Only the old hold/release rows carry these
ALTER TABLE public.escrow_transactions ALTER COLUMN amount DROP NOT NULL;
ALTER TABLE public.escrow_transactions ALTER COLUMN type   DROP NOT NULL;

ALTER TABLE public.escrow_transactions DROP CONSTRAINT IF EXISTS escrow_transactions_status_check;
ALTER TABLE public.escrow_transactions ADD CONSTRAINT escrow_transactions_status_check CHECK (status IN (
  'pending', 'paid', 'releasing', 'released', 'refunded', 'disputed', 'resolving', 'cancelled',
  'processing', 'completed', 'failed', 'reversed' -- old rows
));

-- The database itself refuses a payout that no Stripe transfer stands behind,
-- and amounts that do not add up.
ALTER TABLE public.escrow_transactions DROP CONSTRAINT IF EXISTS escrow_released_has_transfer;
ALTER TABLE public.escrow_transactions ADD CONSTRAINT escrow_released_has_transfer
  CHECK (status <> 'released' OR stripe_transfer_id IS NOT NULL);
ALTER TABLE public.escrow_transactions DROP CONSTRAINT IF EXISTS escrow_amounts_add_up;
ALTER TABLE public.escrow_transactions ADD CONSTRAINT escrow_amounts_add_up
  CHECK (amount_total_cents IS NULL OR commission_cents + payout_cents = amount_total_cents);

CREATE UNIQUE INDEX IF NOT EXISTS uq_escrow_payment_intent
  ON public.escrow_transactions (stripe_payment_intent_id) WHERE amount_total_cents IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_escrow_transfer
  ON public.escrow_transactions (stripe_transfer_id) WHERE amount_total_cents IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_escrow_open_per_ponudba
  ON public.escrow_transactions (ponudba_id) WHERE status NOT IN ('cancelled', 'refunded');
CREATE INDEX IF NOT EXISTS idx_escrow_partner ON public.escrow_transactions (partner_id, status);
CREATE INDEX IF NOT EXISTS idx_escrow_inquiry ON public.escrow_transactions (inquiry_id);
CREATE INDEX IF NOT EXISTS idx_escrow_release_due
  ON public.escrow_transactions (release_due_at) WHERE status = 'paid';

DROP TRIGGER IF EXISTS trg_escrow_transactions_updated_at ON public.escrow_transactions;
CREATE TRIGGER trg_escrow_transactions_updated_at
  BEFORE UPDATE ON public.escrow_transactions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Disputes belong to an escrow transaction; hold_id stays for old rows
ALTER TABLE public.escrow_disputes
  ADD COLUMN IF NOT EXISTS escrow_id uuid REFERENCES public.escrow_transactions(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_escrow_dispute_open
  ON public.escrow_disputes (escrow_id) WHERE status IN ('open', 'investigating', 'escalated');

-- ---------------------------------------------------------------------------
-- Access: browser sessions read their own rows, only the server writes
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Partner sees own escrow transactions" ON public.escrow_transactions;
CREATE POLICY "Partner sees own escrow transactions" ON public.escrow_transactions
  FOR SELECT TO authenticated USING (partner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Parties see escrow disputes" ON public.escrow_disputes;
CREATE POLICY "Parties see escrow disputes" ON public.escrow_disputes
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.escrow_transactions e
    WHERE e.id = escrow_disputes.escrow_id
      AND (SELECT auth.uid()) IN (e.user_id, e.partner_id)
  ));

REVOKE ALL ON public.escrow_transactions, public.escrow_disputes, public.escrow_holds,
              public.escrow_audit_log, public.commission_logs, public.payouts, public.event_processing_log
  FROM anon, authenticated;
GRANT SELECT ON public.escrow_transactions, public.escrow_disputes, public.escrow_holds,
                public.escrow_audit_log, public.payouts
  TO authenticated;

-- ---------------------------------------------------------------------------
-- The nightly database job marked holds as released without paying anyone.
-- /api/cron/escrow-auto-release does it through Stripe.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'escrow-auto-release';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.escrow_auto_release();
-- SECURITY DEFINER and callable by everyone: anyone could forge the audit trail
REVOKE ALL ON FUNCTION public.log_escrow_action(uuid, uuid, text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;

-- The payments view reads old and new rows
CREATE OR REPLACE VIEW public.narocnik_placila WITH (security_invoker = true) AS
SELECT et.id, et.created_at, et.task_id, et.user_id AS narocnik_id,
       COALESCE(et.amount, et.amount_total_cents::numeric / 100)::numeric(12,2) AS znesek_eur,
       et.currency, et.type, et.status, et.stripe_payment_intent_id, et.processed_at,
       pov.title AS povprasevanje_naziv, op.business_name AS obrtnik_naziv,
       h.payment_intent_id AS hold_payment_intent_id, h.status AS hold_status, h.held_at,
       COALESCE(et.released_at, h.released_at) AS released_at,
       EXISTS (
         SELECT 1 FROM public.escrow_disputes d
         WHERE (d.escrow_id = et.id OR d.hold_id = et.hold_id)
           AND d.status NOT IN ('resolved_narocnik', 'resolved_obrtnik')
       ) AS ima_aktiven_spor
FROM public.escrow_transactions et
LEFT JOIN public.povprasevanja pov ON pov.id = COALESCE(et.inquiry_id, et.task_id)
LEFT JOIN public.obrtnik_profiles op ON op.id = COALESCE(et.partner_id, pov.obrtnik_id)
LEFT JOIN public.escrow_holds h ON h.id = et.hold_id;

NOTIFY pgrst, 'reload schema';
