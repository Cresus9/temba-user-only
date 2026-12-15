# Abandoned-checkout reminder (send-checkout-reminders)

Status: **built, not live.** Nothing in this PR is applied, deployed or switched on.

## What it does
Every 15 min, finds orders left unpaid 30–90 min ago (AWAITING_PAYMENT, or CANCELLED with no completed payment, total > 0) for an event that is still published, upcoming, with the ordered ticket types still on sale and in stock, where the buyer has not completed an order for that event since. Sends **one** reminder per order, at most one per buyer per 24 h:
- email (Resend, from Temba <support@tembas.com>) to the checkout address (guest_email, guest_orders.email or the account email; never *@temba.temp);
- OneSignal push only for app users that have an active push token **and** whose checkout the existing app pipeline (notif_enqueue_abandoned_checkouts*) did not already record. Push is off by default.
- WhatsApp: hook only (no dedicated number yet).

Links go to `/e/<slug>?utm_source=reminder&utm_medium=email|push&utm_campaign=abandoned_checkout`.

Respects: notification_preferences (email + order_updates), newsletter unsubscribes, and its own opt-out list (`/rappels/desabonnement`, signed link + List-Unsubscribe one-click header).

## Files
- supabase/migrations/20261215120000_checkout_reminders.sql (UNAPPLIED): log + opt-out tables, settings rows (OFF, dry-run ON), SQL function `checkout_reminder_candidates`, pg_cron job.
- supabase/functions/send-checkout-reminders/index.ts (NEW function) and _shared/checkoutReminder.ts (pure logic + copy).
- supabase/functions/_shared/checkoutReminder_test.mts: `node --test supabase/functions/_shared/checkoutReminder_test.mts`.
- src/pages/ReminderUnsubscribe.tsx (+ test), route `/rappels/desabonnement`.

## Go live (each step needs Thierry's explicit OK)
1. Apply the migration (creates tables, settings OFF, function, cron job; the job does nothing while the switches are OFF).
2. Deploy only `send-checkout-reminders` (never `deploy:functions:paris`). It needs the existing secrets NOTIF_WORKER_SECRET, RESEND_API_KEY (and ONESIGNAL_APP_ID / ONESIGNAL_REST_API_KEY for push). Nothing new to set if those exist.
3. Merge this PR (needed for the unsubscribe page) so the opt-out link works before any email goes out.
4. Preview: POST `{"preview": true}` with the x-worker-secret header. Returns what would be sent; sends and writes nothing.
5. Set `checkout_reminder_dry_run` to false and `checkout_reminder_email_enabled` to true in notification_settings. Push stays off unless `checkout_reminder_push_enabled` is set.
6. Kill switch at any time: set both `..._email_enabled` and `..._push_enabled` to false (or `..._dry_run` to true).
