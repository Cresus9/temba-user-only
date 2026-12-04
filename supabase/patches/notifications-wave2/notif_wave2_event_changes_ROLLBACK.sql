-- notif_wave2_event_changes_ROLLBACK.sql
BEGIN;
DROP TRIGGER IF EXISTS zz_notif_event_change ON public.events;
DROP TRIGGER IF EXISTS zz_notif_event_date_change ON public.event_dates;
UPDATE public.notification_queue SET status = 'cancelled', processed_at = now(), error_message = 'wave2_rollback'
 WHERE status = 'pending' AND metadata->>'kind' IN ('event_changed', 'event_cancelled');
DROP FUNCTION IF EXISTS public.notif_on_event_change();
DROP FUNCTION IF EXISTS public.notif_on_event_date_change();
DROP FUNCTION IF EXISTS public.notif_enqueue_event_update(uuid, uuid, text, text, text, text, text, text, timestamptz);
DELETE FROM public.notification_settings WHERE key IN ('event_change_alerts_enabled', 'event_cancel_alerts_enabled');
COMMIT;
