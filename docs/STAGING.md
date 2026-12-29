# Staging

Status, 29 December 2026: the Supabase project `liftgo-staging` exists, ref `pvjzrfvwaoajcycdcgtq` (Micro,
eu-central-2, Postgres 17.12). It has the 61 migrations, `finish.sql`, the table of Smart Discovery and the made-up data.
The Vercel environment `staging` follows the branch `staging` and has its own Supabase and Stripe variables. Redis and
QStash of staging do not exist yet. Preview no longer gets the production keys, see "Isolation of Preview".

## How the environments connect

```
branch main ──────► Vercel Production ──► Supabase production
                                      ├─► Stripe live
                                      ├─► Redis/QStash production
                                      └─► Resend: real recipients

branch staging ───► Vercel "staging" ───► Supabase liftgo-staging (made-up data)
                                      ├─► Stripe test mode
                                      ├─► Redis/QStash staging
                                      └─► Resend: test recipients only
```

No arrow may lead from staging to a production resource.

## Setting it up, in this order

1. Supabase: create the project `liftgo-staging` in the organisation of production, region eu-central-2,
   Postgres 17. Do not connect it to GitHub: the integration would run the original migrations.
2. Build the database (below).
3. Supabase Auth: site URL and redirect URLs of staging only; Google login needs its own OAuth client or stays off.
4. Create a separate Redis database and separate QStash keys.
5. Stripe test mode: webhook endpoint `<staging>/api/webhooks/stripe`.
   Use the keys and prices of the Stripe sandbox, not the test mode of the main account: both keys, the prices and the test
   tools must belong to one account. The Vercel login also stops the webhooks of Stripe; the tests fetch the real event
   from Stripe and deliver it signed with the secret of staging.
6. Vercel: create the custom environment `staging` for the branch `staging` and enter the variables below.
7. Only now create the branch `staging`. Vercel builds a new branch at once, and before step 6 it would
   use the variables of Preview. Vercel does not build a commit that it has already built for another branch: push to
   `staging` first, or give the branch a commit of its own.

Vercel runs cron jobs only in production. On staging, call `/api/cron/...` by hand with `CRON_SECRET`.

### Database

```bash
node scripts/staging/prepare-migrations.mjs /tmp/staging/supabase/migrations
# in /tmp/staging, linked to the STAGING project:
supabase db push
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/staging/finish.sql
node scripts/staging/seed.mjs
```

The migrations are production history and are not edited. They do not run as they are on a new project,
so the script changes a copy:

| Problem in a new project | In the copy |
|---|---|
| `permission denied for schema realtime`: our function `liftgo_is_participant` may no longer be created there | The function is in the schema `private` |
| `role "reporting" does not exist`: made by hand in production | Role without login is created |
| Welcome e-mail triggers call the address of the production project | Address is `staging.invalid` |
| Links in e-mails lead to the production site; one function would write to GitHub | Address is `staging.invalid`; the script stops at any other outside address |

`finish.sql` adds what production has outside the migrations: closed rights on two functions, the bucket
`agent-uploads` and five database jobs. `stripe-sync-worker` is left out, it calls an external service.
Compared with production afterwards: 92 tables, 1179 columns, 223 RLS policies, 40 triggers, all table
grants and the rights of all 81 functions are the same. Not the same: `pg_graphql` instead of `wrappers`.
That comparison was made on the local stack. `liftgo-staging` was then compared with the local stack: columns, policies,
functions, rights, triggers, indexes and database jobs are the same, no function names a production address, and no
outgoing request was made.

## Variables

Must have their own value on staging:

- Supabase: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `POSTGRES_*`, `DATABASE_URL`
- Stripe: `STRIPE_SECRET_KEY` (`sk_test_`), `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_test_`), `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`
- Stripe prices of test mode: `STRIPE_PRO_PRICE_ID`, `STRIPE_ELITE_PRICE_ID`, `STRIPE_CUSTOMER_PREMIUM_PRICE_ID` and, if used,
  `STRIPE_START_PRICE_ID`. A production build has no fallback for them, and a live price does not exist in test mode: checkout fails
- Redis: `KV_REST_API_URL`, `KV_REST_API_TOKEN`; if set, also `KV_URL`, `REDIS_URL`, `UPSTASH_REDIS_REST_*`
- QStash: `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`
- Application: `CRON_SECRET`, `NEXT_PUBLIC_APP_URL`, `APP_ENV=staging`. The last two together let the forms of
  staging through the CSRF check (`lib/csrf`) and keep its pages from being redirected to liftgo.net (`proxy.ts`).
  Never set `APP_ENV=staging` in production.

Without **both** of these, staging sends to real addresses: `EMAIL_ALLOWED_RECIPIENTS`, `EMAIL_DEV_REDIRECT_TO`.

May stay unset, the feature is then off: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `TWILIO_*`, `VAPID_*`, AI keys,
`EXTERNAL_PROVIDERS_ENABLED`, `EXTERNAL_PROVIDERS_SYNC_ENABLED`, `CONCIERGE_*_ENABLED`, `LLM_POOL_ENABLED`.
`AJPES_HVD_API_KEY` is needed only for the import test.

## Isolation of Preview

Until 28 December 2026 every Preview deployment used production data and live keys. These variables now have
the target Production only. Their values were not changed.

- Supabase: `SUPABASE_*`, `NEXT_PUBLIC_SUPABASE_*`, `POSTGRES_*` (16), `DIRECT_URL`
- Stripe: `STRIPE_SECRET_KEY`, `STRIPE_RESTRICTED_KEY`, the three webhook secrets, the publishable key, the PRO payment link
- Redis and QStash: `KV_*`, `REDIS_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_RESET_TOKEN`, `QSTASH_*`
- E-mail: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `SENDGRID_API_KEY`
- Other: `CRON_SECRET`, `JOB_PROCESSOR_SECRET_TOKEN`, `WEBHOOK_SIGNING_SECRET`, `GITHUB_TOKEN`, `SLACK_BOT_TOKEN`

A deployment keeps the variables it was built with. Preview deployments from before this change still hold the
production keys until they are deleted or the keys are replaced. They are behind the Vercel login.
Do not give a new integration or variable of production the target Preview again.
When the staging database was connected in Vercel, its variables (`STAGING_*`) got the targets Production and Preview.
They were moved to the environment `staging`. The app does not read them; it reads the names without the prefix.
`SUPABASE_SERVICE_ROLE_KEY` must be the secret key of the staging project (`sb_secret_...`). With the publishable key the
app starts, but the server has only the rights of a visitor. Check: `/api/stats/public` logs the number of verified craftsmen.

## Cost

| | Per month |
|---|---|
| Supabase, one more project on the existing Pro plan, Micro | about $10 |
| Stripe test mode | $0 |
| Redis, QStash, Vercel custom environment | not verified; confirm in the dashboards |

## Results, Vercel staging

29 December 2026. Smart Discovery off first, then on (`EXTERNAL_PROVIDERS_ENABLED=true` in `staging` only, made-up companies):

| Test | Result |
|---|---|
| Without the Vercel login: no access | PASS |
| Health; server and browser use `liftgo-staging`; no production ref in the scripts of the search page | PASS |
| Main pages 200; guest is sent to sign-in; test customer signs in, desktop and mobile; no request to production | PASS |
| Smart Discovery: API empty, group hidden, cron refused without the secret, disabled with it | PASS |
| Smart Discovery on, 0, 1, 2 partners: separate group shown; 4: not shown (API and browser, desktop and mobile) | PASS |
| Inactive company and company that objected are hidden; other town and unknown town | PASS |
| Import of an edition, run in the database and rolled back: second run, reused run and small edition refused | PASS |
| Real AJPES import by the cron job on staging | NOT RUN |
| Inquiry stored; repeated inquiry limited; no e-mail sent | PASS |
| Webhook, signed test events: wrong signature refused, second and parallel deliveries processed once | PASS |
| CSRF check of the five handlers that use it: foreign or missing origin refused, staging origin accepted | PASS |
| Matching of craftsmen after an inquiry | NOT RUN, starts only with an e-mail key |
| Stripe sandbox, payment: only the customer pays, two clicks give one payment, declined card, authorisation, unpaid is never released | PASS |
| Stripe sandbox, refund before and after collection: whole amount once, partial and repeated refund refused, admin only | PASS |
| Stripe sandbox, release: craftsman cannot start it; without a Stripe account the payout waits | PASS |
| Stripe sandbox, payout to the craftsman (transfer) | **FAIL** on `main`; PASS with #864, see below |
| Stripe sandbox, PRO: checkout opens with 29 EUR; subscription created, paid, cancelled; late repeat of an event changes nothing | PASS |
| Paying on the hosted checkout page of Stripe | NOT RUN |
| Redis, QStash and the e-mails sent through it, Google login, real e-mail redirect | NOT RUN |

Payout fault, on `main` as well: the payment gets `transfer_group` = offer (`paymentService.ts`), the transfer asks for
`transfer_group` = escrow (`escrowSettlement.ts`). Stripe refuses the transfer: "You cannot use `transfer_group` if the
`source_transaction` already has one set." The money stays collected and the escrow `paid`; nothing is paid twice.
`findTransfer` searches by the same group, so both must change together. Production had no escrow payments on 29 December 2026.
The fix is in #864 and is merged into the branch `staging` for testing.

The CSRF check applies to the five handlers wrapped in `withCsrf`: `POST /api/povprasevanje`, `POST /api/ponudbe`, and
`POST`, `PATCH`, `DELETE` of `/api/partner/offers`. The public inquiry form (`/api/povprasevanje/public`) is not among them.

## Results, local stack

Migrations ran from the beginning on Postgres 17: 61 of 61. The app ran against the stack, outgoing calls blocked.

| Test | Result |
|---|---|
| Smart Discovery off: pages, API and cron job unchanged | PASS |
| Migration `external_providers`; anon and signed-in users refused, `service_role` allowed | PASS |
| Real AJPES import: 4739 companies in 47 s, 4329 active, 410 inactive, no duplicate | PASS |
| Same day again: nothing changes; two at once: one runs; at most 3 a day | PASS |
| AJPES down, 503, refused key, broken file: known entries stay, nothing half stored | PASS |
| File with too few companies: whole edition refused | PASS |
| 0, 1, 2 partners: separate group shown; 3 and 4: not shown (0, 1, 2 and 4 in the browser, desktop and mobile) | PASS |
| Inquiry matches the same craftsmen with the same scores, flags off and on | PASS |
| Webhook: wrong signature refused, second and parallel deliveries processed once | PASS |
| Stripe authorisation, capture, refund with test keys | on Vercel staging, above |
| Redis lock, QStash, Google login, real e-mail redirect | NOT RUN, no resources |

`jest.config.escrow.cjs` with placeholder keys: 70 passed, 18 failed. No failure comes from a fault in the
application:

| Tests | Cause | Kind |
|---|---|---|
| 7 in `escrow.test.ts` | No server on port 3000. Against a running build they pass | environment |
| 1 in `stripe.integration.test.ts` | Needs a real `sk_test_` key | environment |
| 2 in `escrow.test.ts` (create, invalid amount) | Send no login; the API answers 401, as it should | outdated test |
| 4 in `unit.test.ts` | Import `calculateFee`, which `lib/stripe` does not export; fees are in `lib/commission/calculator.ts` | outdated test |
| 2 in `jobProcessorRouting.test.ts` | Expect no handler for `notify_dispute_resolved`; it has one | outdated test |
| 1 each in `envQstashValidation`, `emailFlow` | Expect an older wording; the check still throws | outdated test |

The tests that pass against a server prove little: several accept any status or skip on an error.

## Rollback

- Application: promote the previous deployment in Vercel.
- Smart Discovery: set both `EXTERNAL_PROVIDERS_*` flags to `false` and redeploy. Tables and data stay.
- Staging: remove the Vercel environment, then pause the Supabase project. Production is not touched.
- Rules of `main`: restore the values in the BEFORE column.

## Rules of `main`

AFTER applies since 28 December 2026 (`main-ruleset`), except the two rows marked "open". The second ruleset, `main`,
has no required checks; it is disabled and must stay so.

| Rule | BEFORE | AFTER |
|---|---|---|
| Pull request required | yes | yes |
| Approvals | 2 | 0, one maintainer |
| Code owner review | yes, no CODEOWNERS file exists | no |
| Approval of the last push by someone else | yes | no |
| Extra approval for unattributed changes | yes | no (open, still yes) |
| Conversations resolved | yes | yes |
| Up-to-date branch; Vercel Preview and CodeQL checks | yes | yes |
| Code scanning, Copilot review | yes | yes |
| Force push blocked, signed commits | yes | yes |
| Deployment required before merge | Production | none; Staging once it is proven |
| Bypass | deploy keys, 3 roles, 9 apps, always | administrators, pull requests only (open: two invalid apps removed, 11 entries left) |

## Smart Discovery in production: NO-GO for now

GO needs: the staging above, this E2E repeated there, the migration in production, and the owner's approval.
