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

-- Takes over one edition as a whole: entries, retired entries and the finished run, or nothing.
-- Refuses a run that is no longer 'running', so a run that was given up cannot write later.
CREATE OR REPLACE FUNCTION public.apply_external_provider_edition(
  p_run_id uuid, p_version text, p_source_url text, p_checked_at timestamptz, p_skipped integer, p_rows jsonb
) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_source  text;
  v_known   integer;
  v_rows    integer := jsonb_array_length(p_rows);
  v_retired integer;
BEGIN
  SELECT source INTO v_source FROM public.external_provider_sync_runs
    WHERE id = p_run_id AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Run % is not running', p_run_id; END IF;

  -- Fewer than half of the entries we show means a broken file, not mass closures
  SELECT count(*) INTO v_known FROM public.external_providers WHERE source = v_source AND status = 'active';
  IF v_rows = 0 OR v_rows * 2 < v_known THEN
    RAISE EXCEPTION 'Edition % has only % usable entries, % are known', p_version, v_rows, v_known;
  END IF;

  INSERT INTO public.external_providers AS known (registration_number, business_name, legal_form, skd_code,
      category_slugs, city, postal_code, lat, lng, status, source, source_url, source_version, checked_at)
    SELECT r.registration_number, r.business_name, r.legal_form, r.skd_code, r.category_slugs, r.city,
      r.postal_code, r.lat, r.lng, r.status, v_source, p_source_url, p_version, p_checked_at
    FROM jsonb_to_recordset(p_rows) AS r(registration_number text, business_name text, legal_form text, skd_code text,
      category_slugs text[], city text, postal_code text, lat double precision, lng double precision, status text)
  -- suppressed_at stays as it is
  ON CONFLICT (registration_number) DO UPDATE SET
    business_name = excluded.business_name, legal_form = excluded.legal_form, skd_code = excluded.skd_code,
    category_slugs = excluded.category_slugs, city = excluded.city, postal_code = excluded.postal_code,
    lat = excluded.lat, lng = excluded.lng, status = excluded.status, source = excluded.source,
    source_url = excluded.source_url, source_version = excluded.source_version, checked_at = excluded.checked_at;

  -- No longer published, or no longer in one of our trades: do not show
  UPDATE public.external_providers SET status = 'unknown'
    WHERE source = v_source AND status = 'active' AND source_version <> p_version;
  GET DIAGNOSTICS v_retired = ROW_COUNT;

  UPDATE public.external_provider_sync_runs
    SET status = 'completed', source_version = p_version, imported = v_rows, skipped = p_skipped,
        retired = v_retired, finished_at = now()
    WHERE id = p_run_id;
  RETURN v_retired;
END $$;

REVOKE ALL ON FUNCTION public.apply_external_provider_edition(uuid, text, text, timestamptz, integer, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_external_provider_edition(uuid, text, text, timestamptz, integer, jsonb)
  TO service_role;

NOTIFY pgrst, 'reload schema';
