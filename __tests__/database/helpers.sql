-- Every test file starts with \ir helpers.sql and ends with ROLLBACK.
\set QUIET on
BEGIN;
CREATE SCHEMA test;
GRANT USAGE ON SCHEMA test TO anon, authenticated, service_role;

/** Runs a statement as this user, as PostgREST would. 'rows:N', or the code of the error; nothing of a failed one stays. */
CREATE FUNCTION test.attempt(who text, statement text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint; result text; id uuid;
BEGIN
  IF who NOT IN ('anon', 'service_role') THEN SELECT u.id INTO STRICT id FROM auth.users u WHERE email = who || '@example.test'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', id, 'email', who || '@example.test',
    'role', CASE WHEN id IS NULL THEN who ELSE 'authenticated' END)::text, true);
  PERFORM set_config('role', CASE WHEN id IS NULL THEN who ELSE 'authenticated' END, true);
  BEGIN
    EXECUTE statement;
    GET DIAGNOSTICS n = ROW_COUNT;
    result := 'rows:' || n;
  EXCEPTION WHEN OTHERS THEN result := SQLSTATE;
  END;
  PERFORM set_config('role', 'postgres', true);
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN result;
END $$;

CREATE FUNCTION test.is(name text, got anyelement, want anyelement) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'not ok %: got %, want %', name, got, want; END IF;
  RETURN 'ok ' || name;
END $$;

/** Nothing was written: no right to the table or column, a rule of the row, or no such row for this user. */
CREATE FUNCTION test.refused(name text, who text, statement text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE got text := test.attempt(who, statement);
BEGIN
  IF got NOT IN ('42501', 'rows:0') THEN RAISE EXCEPTION 'not ok %: % could do it or failed for another reason (%)', name, who, got; END IF;
  RETURN 'ok ' || name;
END $$;

-- Two customers, two craftsmen and three admins. Ana has accepted the offer of Bor for 100 EUR and paid it.
INSERT INTO auth.users (id, email) SELECT md5(n)::uuid, n || '@example.test'
  FROM unnest(ARRAY['ana', 'cene', 'bor', 'dan', 'moderator', 'superadmin', 'former']) n;
INSERT INTO profiles (id, email, role, full_name) SELECT md5(n)::uuid, n || '@example.test', r, n
  FROM (VALUES ('ana', 'narocnik'), ('cene', 'narocnik'), ('bor', 'obrtnik'), ('dan', 'obrtnik'), ('moderator', 'narocnik'), ('superadmin', 'narocnik'), ('former', 'narocnik')) v(n, r)
  ON CONFLICT (id) DO UPDATE SET role = excluded.role, full_name = excluded.full_name;
INSERT INTO obrtnik_profiles (id, business_name, is_verified) SELECT md5(n)::uuid, n, true FROM unnest(ARRAY['bor', 'dan']) n ON CONFLICT (id) DO NOTHING;
INSERT INTO admin_users (auth_user_id, email, ime, priimek, vloga, aktiven) SELECT md5(n)::uuid, n || '@example.test', n, n, r::admin_role, a
  FROM (VALUES ('moderator', 'MODERATOR', true), ('superadmin', 'SUPER_ADMIN', true), ('former', 'SUPER_ADMIN', false)) v(n, r, a);

INSERT INTO povprasevanja (id, narocnik_id, obrtnik_id, title, description, location_city, status) VALUES
  (md5('request')::uuid, md5('ana')::uuid, md5('bor')::uuid, 'Kopalnica', 'Menjava pipe', 'Koper', 'v_teku'),
  (md5('open request')::uuid, md5('ana')::uuid, NULL, 'Streha', 'Popravilo', 'Koper', 'odprto');
INSERT INTO ponudbe (id, povprasevanje_id, obrtnik_id, message, price_estimate, price_type, status) VALUES
  (md5('offer')::uuid, md5('request')::uuid, md5('bor')::uuid, 'Pridem jutri', 100, 'fiksna', 'sprejeta'),
  (md5('open offer')::uuid, md5('open request')::uuid, md5('bor')::uuid, 'Pridem pojutrišnjem', 200, 'fiksna', 'poslana');
INSERT INTO escrow_transactions (id, status, type, amount, amount_total_cents, commission_cents, payout_cents, user_id, partner_id, customer_email, inquiry_id, ponudba_id, stripe_payment_intent_id) VALUES
  (md5('escrow')::uuid, 'paid', 'hold', 100, 10000, 1000, 9000, md5('ana')::uuid, md5('bor')::uuid, 'ana@example.test', md5('request')::uuid, md5('offer')::uuid, 'pi_test');
INSERT INTO escrow_audit_log (transaction_id, action, old_state, new_state) VALUES (md5('escrow')::uuid, 'paid', '{"status":"pending"}', '{"status":"paid"}');
INSERT INTO sporocila (id, povprasevanje_id, sender_id, receiver_id, message) VALUES
  (md5('message')::uuid, md5('request')::uuid, md5('bor')::uuid, md5('ana')::uuid, 'Delo je končano');
