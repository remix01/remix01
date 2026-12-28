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

-- One edition is taken over as a whole or not at all
DO $$
DECLARE
  v_run uuid; v_before jsonb; v_retired integer;
  v_row jsonb := '{"registration_number":"1000001","business_name":"Sintetika nova d.o.o.","legal_form":"d.o.o.","skd_code":"43.210","category_slugs":["elektrika"],"city":"Ljubljana","postal_code":"1000","lat":46.05,"lng":14.5,"status":"active"}';
BEGIN
  SELECT id INTO v_run FROM public.external_provider_sync_runs WHERE source = 'test' AND status = 'running';
  INSERT INTO public.external_providers (registration_number, business_name, legal_form, skd_code,
      category_slugs, city, lat, lng, status, source, source_url, source_version, checked_at)
    VALUES ('1000002', 'Sintetika dve d.o.o.', 'd.o.o.', '43.210', '{elektrika}', 'Ljubljana', 46.05, 14.5, 'active', 'test', 'x', '1', now());
  UPDATE public.external_providers SET suppressed_at = now() WHERE registration_number = '1000001';
  SELECT jsonb_agg(to_jsonb(p) ORDER BY p.registration_number) INTO v_before FROM public.external_providers p;

  -- The first entry is good, the second is not
  BEGIN
    PERFORM public.apply_external_provider_edition(v_run, '2', 'x', now(), 0,
      jsonb_build_array(v_row, v_row || '{"registration_number":"1000003","status":"verified"}'));
    RAISE EXCEPTION 'broken edition accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  -- The same business twice
  BEGIN
    PERFORM public.apply_external_provider_edition(v_run, '2', 'x', now(), 0, jsonb_build_array(v_row, v_row));
    RAISE EXCEPTION 'duplicate in one edition accepted';
  EXCEPTION WHEN cardinality_violation THEN NULL; END;
  BEGIN
    PERFORM public.apply_external_provider_edition(v_run, '2', 'x', now(), 0, '[]');
    RAISE EXCEPTION 'empty edition accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Edition%' THEN RAISE; END IF; END;
  IF v_before IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.registration_number) FROM public.external_providers p)
    OR NOT EXISTS (SELECT 1 FROM public.external_provider_sync_runs WHERE id = v_run AND status = 'running')
  THEN RAISE EXCEPTION 'a refused edition left changes'; END IF;

  v_retired := public.apply_external_provider_edition(v_run, '2', 'x', now(), 7, jsonb_build_array(v_row));
  IF v_retired <> 1
    OR NOT EXISTS (SELECT 1 FROM public.external_providers WHERE registration_number = '1000001'
      AND business_name = 'Sintetika nova d.o.o.' AND source = 'test' AND source_version = '2' AND suppressed_at IS NOT NULL)
    OR NOT EXISTS (SELECT 1 FROM public.external_providers WHERE registration_number = '1000002' AND status = 'unknown')
    OR NOT EXISTS (SELECT 1 FROM public.external_provider_sync_runs WHERE id = v_run AND status = 'completed'
      AND imported = 1 AND skipped = 7 AND retired = 1)
  THEN RAISE EXCEPTION 'edition not taken over as expected'; END IF;

  BEGIN
    PERFORM public.apply_external_provider_edition(v_run, '3', 'x', now(), 0, jsonb_build_array(v_row));
    RAISE EXCEPTION 'finished run may still write';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Run%' THEN RAISE; END IF; END;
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
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(r, 'public.apply_external_provider_edition(uuid, text, text, timestamptz, integer, jsonb)', 'EXECUTE')
    THEN RAISE EXCEPTION '% may run the import', r; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname IN ('external_providers', 'external_provider_sync_runs') AND NOT relrowsecurity)
  THEN RAISE EXCEPTION 'row level security is off'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.external_providers'::regclass AND contype = 'f')
  THEN RAISE EXCEPTION 'linked to another table'; END IF;
END $$;
ROLLBACK;
\echo 'external_providers: access test passed'
