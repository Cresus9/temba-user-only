# Notifications wave 2 — SQL (NOT APPLIED)

Needs an explicit "apply" from Thierry. Apply in this order (each file has its own ROLLBACK):

1. `notif_wave2_reminders_guest_PROPOSED.sql` — reminder copy (QR line), exact-ticket link, guest e-mail reminders, claim-batch fallback. **Deploy the notification-worker from this PR right after** (guest footer, event image in e-mails, cap rules).
2. `notif_wave2_abandoned_second_PROPOSED.sql` — second abandoned-checkout reminder (~22h after the first) + cron job.
3. `notif_wave2_event_changes_PROPOSED.sql` — event changed / cancelled alerts (requires 1). Cancellation alerts ship OFF (`event_cancel_alerts_enabled = false`) until the wording is approved.
4. `notif_wave2_new_event_city_PROPOSED.sql` — « Nouveau à {Ville} » + cron job; admin promo 72h gap shared.

Rollback order: 4 → 3 → 2 → 1. Rollbacks restore the live definitions saved on 2026-12-04 (verified byte-identical on a scratch Postgres 17).

`dryrun_scenarios.sql` is the synthetic test run used on the scratch database (never run it on production: it truncates tables).
