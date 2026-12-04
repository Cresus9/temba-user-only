# Notifications wave 2 — SQL (NOT APPLIED)

Needs an explicit "apply" from Thierry.

**Deploy the notification-worker from this PR FIRST, then apply the SQL.** The new worker works with today's SQL
(no behaviour change until the SQL lands). The reverse order is unsafe: the current worker counts all guest e-mails
under one empty user id inside a run (could cancel guest reminders as "daily cap") and would show the member footer.

Apply in this order (each file has its own ROLLBACK):

1. `notif_wave2_reminders_guest_PROPOSED.sql` — reminder copy (QR line), exact-ticket link, guest e-mail reminders, claim-batch fallback.
2. `notif_wave2_abandoned_second_PROPOSED.sql` — second abandoned-checkout reminder (~22h after the first) + cron job.
3. `notif_wave2_event_changes_PROPOSED.sql` — event changed / cancelled alerts (requires 1). Cancellation alerts ship OFF (`event_cancel_alerts_enabled = false`) until the wording is approved.
4. `notif_wave2_new_event_city_PROPOSED.sql` — « Nouveau à {Ville} » + cron job; admin promo 72h gap shared.

Rollback order: 4 → 3 → 2 → 1. Rollbacks restore the live definitions saved on 2026-12-04 (verified byte-identical on a scratch Postgres 17).

`dryrun_scenarios.sql` is the synthetic test run used on the scratch database (never run it on production: it truncates tables).
