-- Payments: who sees them, who can change them, and what the database itself does not accept.
\ir helpers.sql

-- Only the two parties and active admins see a payment
SELECT test.is(who || ' sees payments', test.attempt(who, 'SELECT FROM escrow_transactions'), want)
  FROM (VALUES ('ana', 'rows:1'), ('bor', 'rows:1'), ('moderator', 'rows:1'), ('superadmin', 'rows:1'),
               ('cene', 'rows:0'), ('dan', 'rows:0'), ('former', 'rows:0'), ('anon', '42501')) v(who, want);

-- Nobody writes them past the server, also not the parties and not an admin
SELECT test.refused(who || ': ' || statement, who, statement)
  FROM unnest(ARRAY['ana', 'bor', 'dan', 'moderator', 'superadmin', 'anon']) who, unnest(ARRAY[
    'UPDATE escrow_transactions SET status = ''released'', stripe_transfer_id = ''tr_x''',
    'UPDATE escrow_transactions SET payout_cents = 10000, commission_cents = 0',
    'DELETE FROM escrow_transactions',
    'INSERT INTO escrow_disputes (escrow_id, reason) VALUES (md5(''escrow'')::uuid, ''x'')',
    'UPDATE escrow_disputes SET status = ''resolved_narocnik''',
    'INSERT INTO payouts DEFAULT VALUES',
    'DELETE FROM commission_logs']) statement;

-- The server itself cannot save amounts that do not add up, or a payout without a transfer
SELECT test.is(name, test.attempt('service_role', statement), '23514') FROM (VALUES
  ('commission and payout are the whole amount', 'UPDATE escrow_transactions SET payout_cents = 9500'),
  ('no negative commission', 'UPDATE escrow_transactions SET commission_cents = -1000, payout_cents = 11000'),
  ('no payment of nothing', 'UPDATE escrow_transactions SET amount_total_cents = 0, commission_cents = 0, payout_cents = 0'),
  ('released needs a transfer', 'UPDATE escrow_transactions SET status = ''released''')) v(name, statement);
SELECT test.is('one open payment for an offer', test.attempt('service_role',
  'INSERT INTO escrow_transactions (status, type, amount, amount_total_cents, commission_cents, payout_cents, ponudba_id, stripe_payment_intent_id)
   SELECT status, type, amount, amount_total_cents, commission_cents, payout_cents, ponudba_id, ''pi_second'' FROM escrow_transactions'), '23505');

-- The price that is paid: the craftsman changes it only before the customer accepts
SELECT test.is('the craftsman changes an open offer', test.attempt('bor', 'UPDATE ponudbe SET price_estimate = 250 WHERE id = md5(''open offer'')::uuid'), 'rows:1');
SELECT test.refused(who || ' does not change an accepted price', who, 'UPDATE ponudbe SET price_estimate = 1 WHERE id = md5(''offer'')::uuid')
  FROM unnest(ARRAY['ana', 'bor', 'cene', 'dan', 'anon']) who;

-- A plan or a payout account cannot be given to oneself
SELECT test.refused('bor: ' || change, 'bor', 'UPDATE obrtnik_profiles SET ' || change || ' WHERE id = md5(''bor'')::uuid')
  FROM unnest(ARRAY['subscription_tier = ''pro''', 'stripe_account_id = ''acct_x''', 'stripe_onboarding_complete = true', 'is_verified = false']) change;
SELECT test.refused('ana: ' || change, 'ana', 'UPDATE profiles SET ' || change || ' WHERE id = md5(''ana'')::uuid')
  FROM unnest(ARRAY['subscription_tier = ''pro''', 'role = ''obrtnik''', 'credit_balance = 100', 'stripe_customer_id = ''cus_x''']) change;
ROLLBACK;
