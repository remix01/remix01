-- Access test for 20261228120000_external_providers.sql. Only for a throwaway local database:
--   createdb liftgo_test
--   psql -v ON_ERROR_STOP=1 -d liftgo_test -f __tests__/sql/external_providers_rls.sql
-- Run from the root of the repository. Everything is rolled back.
BEGIN;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
  ALTER ROLE service_role BYPASSRLS;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
-- As in Supabase: new tables are open to everybody until a migration closes them
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;

\ir ../../supabase/migrations_after_release/20261228120000_external_providers.sql
\ir ../../supabase/migrations_after_release/20261228120000_external_providers.sql

SET LOCAL ROLE service_role;
INSERT INTO public.external_providers (registration_number, business_name, legal_form, skd_code,
  category_slugs, city, lat, lng, status, source, source_url, source_version, checked_at)
VALUES ('1000001', 'Sintetika d.o.o.', 'd.o.o.', '43.210', '{elektrika}', 'Ljubljana', 46.05, 14.5,
  'active', 'test', 'https://example.test', '1', now());
INSERT INTO public.external_provider_sync_runs (source) VALUES ('test');

DO $$ BEGIN
  BEGIN
    INSERT INTO public.external_providers SELECT * FROM public.external_providers;
    RAISE EXCEPTION 'duplicate accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.external_provider_sync_runs (source) VALUES ('test');
    RAISE EXCEPTION 'overlapping run accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    UPDATE public.external_providers SET status = 'verified';
    RAISE EXCEPTION 'status verified accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET ROLE;

DO $$ DECLARE r text; t text; q text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH t IN ARRAY ARRAY['external_providers', 'external_provider_sync_runs'] LOOP
      FOREACH q IN ARRAY ARRAY['SELECT 1 FROM public.%I', 'DELETE FROM public.%I', 'UPDATE public.%I SET source = source',
                               'INSERT INTO public.%I (source) VALUES (''x'')'] LOOP
        BEGIN
          EXECUTE format('SET LOCAL ROLE %I', r);
          EXECUTE format(q, t);
          RAISE EXCEPTION '% may run: %', r, format(q, t);
        EXCEPTION WHEN insufficient_privilege THEN NULL; END;
        RESET ROLE;
      END LOOP;
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname IN ('external_providers', 'external_provider_sync_runs') AND NOT relrowsecurity)
  THEN RAISE EXCEPTION 'row level security is off'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.external_providers'::regclass AND contype = 'f')
  THEN RAISE EXCEPTION 'linked to another table'; END IF;
END $$;
ROLLBACK;
\echo 'external_providers: access test passed'
