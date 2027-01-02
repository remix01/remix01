-- Requests, offers, messages and roles: only the own ones.
\ir helpers.sql

-- Requests: the craftsman of a request and its customer; others only an open one, and no visitor
SELECT test.is(who || ' finds requests', test.attempt(who, 'SELECT id FROM povprasevanja'), want)
  FROM (VALUES ('ana', 'rows:2'), ('bor', 'rows:2'), ('dan', 'rows:1'), ('cene', 'rows:0'), ('former', 'rows:0')) v(who, want);
SELECT test.is('a visitor reads no request', test.attempt('anon', 'SELECT id FROM povprasevanja') IN ('42501', 'rows:0'), true);
SELECT test.refused(who || ' does not change a request of Ana', who, 'UPDATE povprasevanja SET title = ''x'' WHERE id = md5(''request'')::uuid')
  FROM unnest(ARRAY['bor', 'cene', 'dan', 'anon']) who;
SELECT test.refused('a request cannot be given to another customer', 'ana', 'UPDATE povprasevanja SET narocnik_id = md5(''cene'')::uuid WHERE id = md5(''request'')::uuid');
SELECT test.refused('no request in the name of somebody else', 'cene', 'INSERT INTO povprasevanja (narocnik_id, title, location_city) VALUES (md5(''ana'')::uuid, ''x'', ''Koper'')');

-- Offers
SELECT test.is(who || ' sees offers', test.attempt(who, 'SELECT FROM ponudbe'), want)
  FROM (VALUES ('ana', 'rows:2'), ('bor', 'rows:2'), ('cene', 'rows:0'), ('dan', 'rows:0'), ('anon', 'rows:0')) v(who, want);
SELECT test.refused('no offer in the name of another craftsman', 'dan',
  'INSERT INTO ponudbe (povprasevanje_id, obrtnik_id, message, price_estimate) VALUES (md5(''open request'')::uuid, md5(''bor'')::uuid, ''x'', 1)');
SELECT test.refused(who || ' does not accept past accept_ponudba()', who, 'UPDATE ponudbe SET status = ''sprejeta'' WHERE id = md5(''open offer'')::uuid')
  FROM unnest(ARRAY['ana', 'bor', 'cene', 'dan']) who;
SELECT test.refused('the accepted offer stays', who, 'DELETE FROM ponudbe') FROM unnest(ARRAY['ana', 'bor', 'dan']) who;

-- accept_ponudba(): only the customer, only the own request, only once
SELECT test.is(who || ' as ' || claimed, test.attempt(who,
    format('SELECT accept_ponudba(md5(''open offer'')::uuid, md5(''open request'')::uuid, md5(%L)::uuid)', claimed)), want)
  FROM (VALUES ('cene', 'cene', '42501'), ('cene', 'ana', '42501'), ('bor', 'ana', '42501'), ('anon', 'ana', '42501'),
               ('ana', 'ana', 'rows:1'), ('ana', 'ana', 'P0001')) v(who, claimed, want);
SELECT test.is('the accepted craftsman has the request', (SELECT obrtnik_id FROM povprasevanja WHERE id = md5('open request')::uuid), md5('bor')::uuid);

-- Messages, which are evidence in a dispute
SELECT test.is(who || ' reads messages', test.attempt(who, 'SELECT FROM sporocila'), want)
  FROM (VALUES ('ana', 'rows:1'), ('bor', 'rows:1'), ('cene', 'rows:0'), ('dan', 'rows:0'), ('anon', 'rows:0')) v(who, want);
SELECT test.refused('no message in the name of somebody else', 'ana',
  'INSERT INTO sporocila (povprasevanje_id, sender_id, receiver_id, message) VALUES (md5(''request'')::uuid, md5(''bor'')::uuid, md5(''ana'')::uuid, ''x'')');
SELECT test.refused(who || ' deletes no message', who, 'DELETE FROM sporocila') FROM unnest(ARRAY['ana', 'bor', 'dan']) who;
SELECT test.refused(who || ' does not rewrite a message', who, 'UPDATE sporocila SET message = ''x''') FROM unnest(ARRAY['bor', 'cene', 'dan', 'anon']) who;

-- Roles: only a super admin gives them
SELECT test.refused(who || ' becomes no admin', who, format('INSERT INTO admin_users (auth_user_id, email, ime, priimek, vloga) VALUES (md5(%L)::uuid, ''x@example.test'', ''x'', ''x'', ''SUPER_ADMIN'')', who))
  FROM unnest(ARRAY['ana', 'bor', 'former', 'moderator']) who;
SELECT test.refused(who || ' raises no role', who, 'UPDATE admin_users SET vloga = ''SUPER_ADMIN'', aktiven = true') FROM unnest(ARRAY['ana', 'former', 'moderator', 'anon']) who;
ROLLBACK;
