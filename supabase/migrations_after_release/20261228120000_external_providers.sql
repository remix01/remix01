-- Craftsmen from the public business register who have no LiftGO account.
-- NOT applied automatically: run before enabling EXTERNAL_PROVIDERS_SYNC_ENABLED.
-- Deliberately without a link to auth.users, profiles or obrtnik_profiles, and without e-mail,
-- phone, street or owner columns: such an entry cannot sign in, be verified, bid or get inquiries.
-- Only the server (service_role) may read or write here.

CREATE TABLE IF NOT EXISTS public.external_providers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_number text NOT NULL UNIQUE CHECK (registration_number ~ '^[0-9]{7}$'),
  business_name       text NOT NULL CHECK (length(btrim(business_name)) BETWEEN 2 AND 300),
  legal_form          text NOT NULL,
  -- Main activity, SKD 2025
  skd_code            text NOT NULL CHECK (skd_code ~ '^[0-9]{2}\.[0-9]{3}$'),
  category_slugs      text[] NOT NULL CHECK (cardinality(category_slugs) > 0),
  city                text NOT NULL,
  postal_code         text CHECK (postal_code ~ '^[1-9][0-9]{3}$'),
  -- Centre of the town, never an address
  lat                 double precision NOT NULL CHECK (lat BETWEEN 45 AND 47),
  lng                 double precision NOT NULL CHECK (lng BETWEEN 13 AND 17),
  -- State in the register. Only 'active' entries are shown.
  status              text NOT NULL CHECK (status IN ('active', 'inactive', 'unknown')),
  source              text NOT NULL,
  source_url          text NOT NULL,
  source_version      text NOT NULL,
  checked_at          timestamptz NOT NULL,
  -- Set by hand when the business objects to being listed. The sync never clears it.
  suppressed_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_external_providers_category
  ON public.external_providers USING gin (category_slugs)
  WHERE status = 'active' AND suppressed_at IS NULL;

-- One row per attempt: monitoring, daily limit and "this version is already in".
CREATE TABLE IF NOT EXISTS public.external_provider_sync_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source         text NOT NULL,
  source_version text,
  status         text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'unchanged', 'failed')),
  imported       integer NOT NULL DEFAULT 0,
  skipped        integer NOT NULL DEFAULT 0,
  retired        integer NOT NULL DEFAULT 0,
  error          text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);

CREATE INDEX IF NOT EXISTS idx_external_provider_sync_runs_started
  ON public.external_provider_sync_runs (source, started_at DESC);
-- Two runs of one source can never overlap, even without Redis
CREATE UNIQUE INDEX IF NOT EXISTS uq_external_provider_sync_runs_running
  ON public.external_provider_sync_runs (source) WHERE status = 'running';

ALTER TABLE public.external_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_provider_sync_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.external_providers, public.external_provider_sync_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.external_providers, public.external_provider_sync_runs TO service_role;

NOTIFY pgrst, 'reload schema';
