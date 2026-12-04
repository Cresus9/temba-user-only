-- notif_wave2_abandoned_second_ROLLBACK.sql
BEGIN;
SELECT cron.unschedule('notification-abandoned-checkout-second-every-15-min');
UPDATE public.notification_queue SET status = 'cancelled', processed_at = now(), error_message = 'wave2_rollback'
 WHERE status = 'pending' AND dedupe_key LIKE 'abandoned_checkout2:%';
DROP FUNCTION IF EXISTS public.notif_enqueue_abandoned_checkouts_second();
DELETE FROM public.notification_settings WHERE key IN ('abandoned_checkout_second_enabled', 'abandoned_checkout_second_delay_hours');
COMMIT;
