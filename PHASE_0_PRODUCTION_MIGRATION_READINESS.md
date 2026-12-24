# Phase 0 – Production Migration Readiness

Review date: 24 December 2026 · Branch: `claude/modest-clarke-zqk09e` · Live application: `889cfde`

## Status update – 24 December 2026, 22:15 UTC

**The six migrations are already in production.** Pull request #818 was merged into `main` at 21:45:52 UTC. The Supabase integration then applied them by itself and reported success at 21:46:36. This is the risk described as B2. The assessment below was written before that and is kept as the record.

Result of the read-only preflight from section 6, run after the fact:

| Check | Expected before migration | Found |
|---|---|---|
| Latest migration | `20261224081729` | `20261224130400` – all six recorded |
| Nightly `escrow-auto-release` job | Present | **Removed** |
| Escrow, holds, disputes, commissions | 0 rows | 0 rows |
| Offers with an unknown status | None | None |
| Tables with another owner | None | None |
| `referrals` exists | Yes | Yes |

**The new application is not live.** Vercel blocked the production deployment of `3b764bc`, pointing to its verified-commits rule; GitHub reports that commit as unverified. The old application (`889cfde`) therefore runs on the new schema, the interim state described in section 1. No runtime errors were logged from the merge until 22:13 UTC, and the main pages respond.

**The blocked version still contains the seven-day automatic release.** The fix was committed after #818 was merged. Do not force that deployment; release the version with the fix.

Next steps, in this order:

1. Merge the escrow fix into `main` with a merge method that gives a verified commit ("Squash and merge" or "Create a merge commit" on GitHub, not "Rebase and merge"). This also releases the application.
2. Check the release, then continue with steps 5 and 6 of the execution order in section 6.
3. Still confirm the backup (B1). The rollback script applies only while no new data has been stored.

---

## Decision (before the merge)

**NO-GO today.** The SQL itself is ready; the conditions around it are not.

| Step | Decision | What is missing |
|---|---|---|
| Six database migrations | **NO-GO → GO** when B1–B3 are closed | Backup confirmation, control over automatic migration, read-only preflight |
| Application release | **NO-GO** | B1–B3, because the migrations come first. B4 is closed in code |
| Accepting escrow payments | **NO-GO** | B5–B8 |
| `20261224190000` (hides craftsman contact and payout data) | **After the release only** | The new application must be live |

Nothing was executed, deployed or configured in production for this review.

### Blockers

| # | Blocker | Blocks | Who closes it |
|---|---|---|---|
| **B1** | No evidence yet that a recent, restorable backup exists | Migrations | Owner, in the Supabase dashboard |
| **B2** | **A push to `main` starts Supabase's migration step against production.** It ran and failed three times today. It failed only because the repository did not match the production history; this branch fixes that, so the next merge could apply the pending migrations by itself | Migrations, merge | Owner decides: turn off "Deploy to production", or accept the merge as the execution |
| **B3** | The read-only preflight (section 6) has not been run, because no SQL was allowed in this review | Migrations | Claude, after approval |
| ~~B4~~ | Seven-day automatic release. **Closed in code on this branch, not deployed** | – | Done |
| **B5** | The live Stripe webhook receives no `payment_intent.*` event | Payments | Owner, or Claude after approval |
| **B6** | `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is missing in production; `/api/health` returns 503 because of it | Payments | Owner, in Vercel |
| **B7** | Stripe pays the platform balance out to the bank automatically every Monday, so held customer money would leave the account | Payments | Owner decision |
| **B8** | The configured Upstash Redis host no longer exists (`ENOTFOUND`) | Payments | Owner |

B5–B8 do not make the six migrations unsafe.

---

## 1. Migration-by-migration review

### How it was checked

- The production migration list was compared with the repository: 44 applied versions, latest `20261224081729`, all present as files. None of the six is applied.
- A database was rebuilt locally from the full history. It matched the production schema snapshot taken earlier today (2,062 objects).
- The six files were run on it in one transaction, as a role **without** superuser rights: **0.14 s, no errors**. They also run twice without errors.
- A forced error at the end of the transaction left nothing behind.
- 43 access and integrity checks: 40 pass with the six migrations. The other three (craftsman phone, Stripe ID, e-mail) pass only after `20261224190000`.

**Limits of this evidence.** The local server is PostgreSQL 16; production is 17.6. Tables were empty locally. No statement in the six files is known to behave differently on 17, but a rehearsal on a Supabase preview branch would remove the doubt.

### Order and dependencies

| Order | File | Depends on |
|---|---|---|
| 1 | `20261224100000_production_drift` | Production history |
| 2 | `20261224130000_security_access_control` | Existing `is_admin()` and tables |
| 3 | `20261224130100_webhook_processing_status` | Existing `event_processing_log` |
| 4 | `20261224130200_commission_logs_missing_columns` | Existing `escrow_transactions`, `commission_logs` |
| 5 | `20261224130300_escrow_alignment` | 2 (it replaces the payments view that 2 secures) |
| 6 | `20261224130400_missing_application_objects` | Existing tables |

The timestamp order is correct. None of the files uses statements that are forbidden in a transaction.

### Review

| # | What it does | Effect on the live application | Risk |
|---|---|---|---|
| 1 | Records objects that were created by hand | **None.** It stops at the first check, because `referrals` exists | Very low |
| 2 | HITL decisions restricted; offer price and status protected; legacy `offers` and `partners` closed; payout fields of craftsmen protected; public card without a phone number | Offer creation, editing and `accept_ponudba()` keep working. The unsafe direct "mark as paid" update stops working, as intended | Low–medium |
| 3 | Processing status for webhooks; `idempotency_keys` table | Live code already uses `status` when a webhook fails, and expects the table. Requests with an `Idempotency-Key` stop failing with 503 | Low |
| 4 | Missing commission columns; one commission per escrow and per transfer | Ends the hourly production error `commission_logs.transfer_attempts does not exist` | Low |
| 5 | Escrow columns, constraints and rights; removes the nightly job | See the interim risk below | **Medium** |
| 6 | Six missing tables and a few columns | Additive. Live code already uses most of them | Low |

### Interim risk: old application on the new schema

Today every escrow write of the live application fails because of missing columns. After migration 5 those writes can succeed while the **old** code is still live. That code:

- lets a craftsman release their own payment,
- marks a payout as released after collecting the money, without a Stripe transfer,
- creates escrow payments in `/api/escrow/create` without checking who is signed in.

The new database rule refuses `released` without a transfer ID, so a false payout cannot be stored. The old nightly route would then have collected the money and refunded it.

Exposure is small: escrow tables were empty earlier today, no page in the application starts a payment, and the publishable key is missing. **Still, release the new application the same day, and in any case within seven days of the migrations.**

### Locks

About 17 existing tables are locked briefly, including `obrtnik_profiles` and `ponudbe`. Use `lock_timeout = 5s`: if a table is busy, everything is rolled back and can be repeated. No existing rows are changed or deleted.

### Irreversible or hard-to-reverse operations

| Operation | Can it be undone? |
|---|---|
| Removing `escrow_auto_release()` and its job | Yes, the source is in `20260329084729`. **It should not be restored** |
| Replaced policies, rights, functions and views | Yes, with the rollback script. This reopens the old access gaps |
| Relaxed `NOT NULL` rules | Only while no row uses the new freedom |
| Removing new columns and tables | Technically yes, but **data written to them is lost** |
| Money moved in Stripe | **No.** A database restore does not undo captures, transfers or refunds |

---

## 2. Security assessment

**Closed by the six migrations**

- Any signed-in user could approve AI requests without a named approver.
- A customer could change the price or status of an offer directly.
- Legacy offers and partner rows were readable by everyone.
- The payments view ran with its owner's rights and exposed all payments.
- Anyone could write entries to the escrow audit log.
- Browser sessions had write rights on escrow, commission and payout tables.

**Still open after the six migrations**

- Craftsman phone numbers, e-mails and Stripe IDs stay readable until the release and `20261224190000`. This gap exists today; the migrations do not create it. The file was moved to `supabase/migrations_after_release/` so that a merge cannot apply it too early.
- Without Redis, rate limits work only per server instance, and scheduled jobs run without protection against overlap.
- The live Resend webhook accepts unsigned requests when its secret is missing. The secret is set, so this is not exploitable now; the new code also closes that case.
- Five suites, including attack-vector, role-escalation and race-condition tests, do not run at all (section 7).

---

## 3. Payment and escrow assessment

### The obsolete nightly SQL job

`escrow_auto_release()` marks holds older than seven days as `released` and records a completed release. It never contacts Stripe.

| Question | Answer |
|---|---|
| Is it a risk now? | **Yes, it is still scheduled in production** (as read earlier today). It has had no effect, because `escrow_holds` is empty |
| After migration 5? | The schedule and the function are both removed; confirmed locally |
| Can another path store `released` in `escrow_transactions` without a transfer? | **No.** The database refuses it, also for the server role |
| Does the database verify the transfer with Stripe? | No, it can only require the ID. The new code stores the ID only from Stripe's own response |
| What remains? | `escrow_holds.status` has no such rule. No application code writes to that table. An additional constraint is optional |

If the job belongs to another database user, migration 5 fails and rolls back completely. The preflight checks this.

### Seven-day automatic release: finding

**The new code now meets the business rule.** Three places released money by date; all are removed on this branch:

- the daily `/api/cron/escrow-auto-release` no longer releases anything. It only finishes interrupted settlements, reconciles with Stripe, collects expiring authorisations and adds commission records;
- a queued `release_escrow` job no longer pays;
- new payments get no `release_due_at`, and `ESCROW_AUTO_RELEASE_DAYS` is no longer used.

A payout starts only from the customer's confirmation or a finance admin. The hourly retry repeats only payouts that were already decided.

**Remaining gap:** nobody is reminded yet. If a customer does not respond, the money stays held until an admin acts, so someone must check unconfirmed payments by hand until step 2 below exists.

One part must stay: a card authorisation is normally valid for [7 days](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method). The daily job therefore collects the money after five days and holds it on the platform account. **That is holding, not releasing**, but customers must be told about it in the terms.

### Proposed policy

**Time alone never releases money. A payout needs the customer's confirmation or a recorded admin decision.**

| Moment | Action | Money |
|---|---|---|
| Payment | Funds authorised, collected before the authorisation expires | Held |
| Craftsman reports the work as finished | Time and optional photos are stored; the customer is notified | Held |
| Customer confirms | Release starts immediately | **Released** |
| Customer reports a problem | Dispute opens; reminders stop | Frozen |
| No answer after 2, 5 and 7 days | Reminders to the customer | Held |
| No answer after 10 days | Case goes to the admin queue; both sides are told | Held |
| Admin review | Release, refund or extend, with a written reason and evidence | Per decision |
| Craftsman never reports completion | Reminder to the craftsman after the agreed date, then admin review | Held |
| Day 60 after payment | Mandatory admin escalation, before Stripe's holding limit (guidance: up to 90 days) | Held |

The day counts are proposals for you to confirm.

**Implementation, in two steps**

1. **Before the release: done.** Time-based release removed, with tests that an old, unconfirmed payment is never released.
2. **Afterwards:** a seventh migration with completion, confirmation, reminder and escalation fields, and a database rule that `released` also requires a confirmation. Add the reminders and the admin queue.

"Confirm completion" on the customer page currently closes the request but does not release the payment. Step 2 should join the two actions.

### Platform payouts (B7)

The Stripe account pays out automatically every Monday with a three-day delay. Escrow money collected on day 5 can therefore reach the company bank account before the craftsman is paid, and a later transfer or refund may fail. Before accepting escrow payments, switch platform payouts to manual or keep a sufficient reserve. Have the holding of customer funds reviewed by a legal or tax adviser.

---

## 4. Webhook readiness

### Stripe

Endpoint `https://liftgo.net/api/webhooks/stripe` is enabled in live mode; the route responds.

| Event | Subscribed | Handled by the new code | Action |
|---|---|---|---|
| `payment_intent.amount_capturable_updated` | **No** | Yes – funds authorised | **Add** |
| `payment_intent.succeeded` | **No** | Yes – funds collected | **Add** |
| `payment_intent.payment_failed` | **No** | Yes – failed payment | **Add** |
| `payment_intent.canceled` | **No** | Yes – authorisation cancelled or expired | **Add** |
| `charge.refunded`, `charge.dispute.created`, `transfer.created` | Yes | Yes | None |
| `checkout.session.completed` | Yes | Yes | None |
| `customer.subscription.created` / `updated` / `deleted` | Yes | Yes | None |
| `invoice.payment_succeeded` / `payment_failed` | Yes | Yes | None |
| `charge.dispute.closed`, `transfer.reversed` | Yes | **No** | Handle manually for now; add handlers before volume grows |

**Correction to my earlier order:** add the four events **after** the application release, not before. The old code handles only two of them, and with weaker rules.

The daily reconciliation is a fallback for lost events. It does not replace them.

### Resend

One endpoint is enabled for delivered, opened, clicked, bounced and complained. An unsigned test request with an unknown event type was refused with 401, so a signing secret is configured. Whether it is the **matching** secret is unproven: Resend lists no deliveries. Confirm it with the first real e-mail.

---

## 5. Environment configuration checklist

No secret values were read. Status comes from application behaviour, not from the Vercel variable list.

| Item | Status | Evidence |
|---|---|---|
| `CRON_SECRET` | ✅ Configured | Protected jobs return 200 in production; without the secret the code always returns 401 |
| `RESEND_WEBHOOK_SECRET` | ✅ Configured, match unproven | Unsigned request refused with 401 |
| Supabase and Stripe server keys, Stripe webhook secrets | ✅ Present | `/api/health` reports nothing missing |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | ❌ **Missing** | `/api/health` returns 503. It needs a new build after it is set |
| Upstash Redis | ❌ **Host does not exist** | Repeated `ENOTFOUND` in production logs |
| QStash | ⚠️ Not verified | Check that messages are delivered |
| `EMAIL_PROVIDER`, `SENTRY_DSN` | ⚠️ Reported missing | Optional for startup. Without `SENTRY_DSN`, check that errors reach Sentry |
| `ESCROW_AUTO_RELEASE_DAYS` | Not used by the new code | Can be removed from Vercel after the release |

---

## 6. Backup and recovery plan

### Status

- The organisation is on Supabase Pro. [Supabase documents](https://supabase.com/docs/guides/platform/backups) daily backups kept for seven days for this plan.
- **Not verified:** the date of the latest backup, point-in-time recovery, and whether a restore has ever been tested. The available tools do not show this.
- A daily backup can lose up to a day of data. A restore makes the project unavailable and does not bring back files deleted from Storage.

### Before execution (closes B1)

1. In Supabase, open **Database → Backups** and note the time of the latest completed backup.
2. Take an extra export with `supabase db dump` for roles, schema and data. Store it encrypted, outside the repository.
3. Restore that export into a separate project once and compare the row counts of the main tables.
4. Decide whether to buy point-in-time recovery before live payments start.

### Read-only preflight (closes B3)

```sql
-- 1. Latest version must be 20261224081729
SELECT max(version) FROM supabase_migrations.schema_migrations;
-- 2. Job owner must be the user that runs the migrations
SELECT jobid, jobname, username, active FROM cron.job WHERE jobname = 'escrow-auto-release';
-- 3. All must be 0
SELECT (SELECT count(*) FROM public.escrow_transactions) AS escrow,
       (SELECT count(*) FROM public.escrow_holds)        AS holds,
       (SELECT count(*) FROM public.escrow_disputes)     AS disputes,
       (SELECT count(*) FROM public.commission_logs)     AS commissions;
-- 4. Must return no rows
SELECT status, count(*) FROM public.ponudbe
 WHERE status NOT IN ('draft','poslana','sprejeta','zavrnjena','preklicana','umaknjena') GROUP BY 1;
-- 5. Must return no rows (tables the migrations cannot change)
SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' AND tableowner <> 'postgres';
-- 6. Must be true, so that migration 1 does nothing
SELECT to_regclass('public.referrals') IS NOT NULL;
```

**Stop if any result differs.**

### Execution order (each step only after approval)

1. Close B1 and B2; run the preflight.
2. Run the six files in one transaction with `lock_timeout = 5s` and a 60-second statement limit. Record the six versions in the migration history in the same transaction, so that the integration does not run them again.
3. Check that the nightly job is gone, the new constraints exist, `/api/health` is unchanged and there are no new database errors. Submit and accept a test offer.
4. Release the application.
5. Add the four Stripe events. Complete one small test payment, including release and refund.
6. Move `20261224190000` into `supabase/migrations/` and apply it.

### If something goes wrong

| Situation | Response |
|---|---|
| Error during step 2 | The transaction rolls back by itself. Nothing to repair |
| Problem afterwards, no new data yet | Run `supabase/rollback/phase0_rollback.sql`, or only the affected part |
| New payment, webhook or offer data already stored | **Do not roll back.** Fix with a new migration. The script stops by itself in these cases |
| Problem in the application | Roll back the Vercel release. Stop escrow payments first, because the old code has the weaknesses in section 1 |
| Data damaged | Restore the backup, then reconcile every payment with Stripe |

The rollback script was tested locally. The schema afterwards equalled the original except for the nightly job, which it leaves out on purpose. The six migrations then applied again without errors.

---

## 7. Test failures

The full suite was run again on both versions: live `889cfde` and this branch.

| | Live version | This branch |
|---|---|---|
| Passed | 696 | 763 |
| Failed | 75 | 73 |
| Failing only on this branch | – | **0** |

**No regression was found.** Six older tests are missing by name because they were rewritten with the code they covered. One more in the escrow suite was also replaced. The separate escrow configuration gives 70 passed and 18 failed on both versions; these overlap with the 73.

| Cause of the 73 failures | Count | Meaning |
|---|---|---|
| Needs a live database, server or test keys | 40 | 24 state-machine, 11 lead, 5 escrow suites |
| Test setup is broken (module format, missing browser or mock functions) | 14 | Includes the 5 security, race and integration suites below |
| Test compares exact source text that has since changed | 13 | Contract tests. In the two about offer ownership, the check exists in the code |
| Test expects old behaviour | 6 | QStash message, job routing, onboarding states |

**The most important gap:** five suites never start: attack vectors, race conditions, role escalation, escrow flow and agent latency. With the setup repaired temporarily, 47 of their 51 tests fail, mainly because they call an interface that no longer exists. They prove nothing in either direction. Rewrite them before live payments.

The two onboarding failures deserve a product check: a craftsman with an old `completed` or `blocked` state can be refused a transition.

---

## 8. `/api/tasks` investigation

**I withdraw my earlier recommendation to remove it now.** It has no known users but more dependencies than I stated.

| Finding | Detail |
|---|---|
| Traffic | No requests in the available production logs (up to 7 days) |
| Callers | No page or component calls it; only a documentation example does |
| `POST /api/tasks` | Cannot work today: it writes columns and statuses that `service_requests` does not have |
| `/assign`, `/expire`, `/publish`, `/filter` | A **different** system, based on the `tasks` table |
| Shared code | Its orchestrator is also used by the matching engine, the job worker and a saga |
| Scheduled jobs | SLA expiry, review reminders, weekly digest and Grafana metrics read `tasks` |
| Database | Escrow, assignment, event and SLA tables reference `tasks` |
| Guards | Two contract tests and the migration matrix list these routes |
| External clients | Cannot be excluded from the code |

**Recommendation:** leave it unchanged in Phase 0. Later, log its use for 30 days, then return a clear "retired" response from the main route only. Remove code after that. Do not drop the `tasks` or `service_requests` tables without a separate review.

---

## Final recommendation

**NO-GO for production execution today.**

The migrations become **GO** when:

- [ ] B1: a recent backup is confirmed and an extra export has been restored once
- [ ] B2: the automatic migration on `main` is switched off or explicitly accepted
- [ ] B3: the preflight returns the expected results
- [ ] A release date for the application is set, the same day if possible
- [ ] Explicit approval is given for execution

The application release follows the migrations. Live escrow payments additionally need B5–B8.

**Until B2 is decided, do not merge this branch into `main`.**

### Reviewed files (SHA-256)

```
43ca34a6d163eb87a06ea32e038d013366b0b06f24b044ba9163986bb03d5ceb  20261224100000_production_drift.sql
631424b51d6e9dc82b553d11fccd121a4d3622ea8f39288cb9158203bdf8ea7f  20261224130000_security_access_control.sql
b42ae10f887ccd79fdc04024ce9812e791386efe31a793e6b4c5cb475ec6a699  20261224130100_webhook_processing_status.sql
7bc96e8dcfbd608d44ea0cd49788be59eaf0901eff7482af3bdea6ff3deaaf15  20261224130200_commission_logs_missing_columns.sql
a3611df60cf4675afb2978180708e34d8dc72cc3d010b1b5fa34e95a3b9a9c86  20261224130300_escrow_alignment.sql
423cc6597c94438e6c7ef68f5e30868be0590d3799e393f02bc194b9b9cd6d47  20261224130400_missing_application_objects.sql
```
