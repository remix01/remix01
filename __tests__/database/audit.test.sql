-- The audit trail of payments: complete for those who may read it, and nobody changes it.
\ir helpers.sql

SELECT test.is(who || ' reads the trail', test.attempt(who, 'SELECT FROM escrow_audit_log'), want)
  FROM (VALUES ('ana', 'rows:1'), ('moderator', 'rows:1'), ('superadmin', 'rows:1'), ('cene', 'rows:0'), ('dan', 'rows:0'), ('former', 'rows:0'), ('anon', '42501')) v(who, want);

-- Also not the server, whose key passes every rule of the rows
SELECT test.refused(who || ': ' || statement, who, statement)
  FROM unnest(ARRAY['ana', 'bor', 'moderator', 'superadmin', 'service_role', 'anon']) who, unnest(ARRAY[
    'UPDATE escrow_audit_log SET new_state = ''{}''', 'DELETE FROM escrow_audit_log']) statement;
SELECT test.refused(who || ' adds nothing', who, 'INSERT INTO escrow_audit_log (transaction_id, action) VALUES (md5(''escrow'')::uuid, ''released'')')
  FROM unnest(ARRAY['ana', 'bor', 'moderator', 'superadmin', 'anon']) who;
SELECT test.is('the server adds', test.attempt('service_role', 'INSERT INTO escrow_audit_log (transaction_id, action) VALUES (md5(''escrow'')::uuid, ''released'')'), 'rows:1');
SELECT test.is('every entry is still there', (SELECT count(*) FROM escrow_audit_log), 2::bigint);

-- A payment cannot disappear together with its trail
SELECT test.is('a payment with a trail stays', test.attempt('service_role', 'DELETE FROM escrow_transactions') LIKE 'rows:%', false);
SELECT test.is('and is still there', (SELECT count(*) FROM escrow_transactions), 1::bigint);

SELECT test.is(who || ' writes no admin log', test.attempt(who, 'INSERT INTO admin_audit_log DEFAULT VALUES'), '42501') FROM unnest(ARRAY['ana', 'bor', 'former', 'anon']) who;
SELECT test.refused(who || ' deletes no admin log', who, 'DELETE FROM admin_audit_log') FROM unnest(ARRAY['ana', 'moderator', 'superadmin', 'anon']) who;
ROLLBACK;
