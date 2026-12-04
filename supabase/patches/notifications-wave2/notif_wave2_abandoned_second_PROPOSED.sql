-- notif_wave2_abandoned_second_PROPOSED.sql — NOT APPLIED. Needs an explicit "apply" from Thierry.
-- Wave 2, item 4: one second abandoned-checkout reminder (in-app + push), about 22h after the first one.
-- Sent only when ALL of these hold:
--   * the checkout is still not completed and the first reminder was really enqueued (not skipped by prefs);
--   * no COMPLETED order by that person for that event since the checkout started;
--   * the event is PUBLISHED, not deleted, not past, ticket sales are on (a ticket type with sales_enabled),
--     at least one sales-enabled ticket type has available > 0, and the chosen date is not SOLD_OUT/cancelled;
--   * order-updates preference on; at most once per person per event (dedupe abandoned_checkout2:<user>:<event>).
-- The worker still applies push prefs, quiet hours (22h–7h) and the daily push cap. « Épuisé » logic untouched.
-- New pg_cron job "notification-abandoned-checkout-second-every-15-min" (plain SQL call, no secret in it).
-- No table or column changes. 2 setting rows. Rollback: notif_wave2_abandoned_second_ROLLBACK.sql
BEGIN;

INSERT INTO public.notification_settings (key, value) VALUES
  ('abandoned_checkout_second_enabled', 'true'::jsonb),
  ('abandoned_checkout_second_delay_hours', '22'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.notif_enqueue_abandoned_checkouts_second()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_delay int := coalesce((notif_setting('abandoned_checkout_second_delay_hours') #>> '{}')::int, 22);
  r record; n int := 0; v_prefs record; v_title text; v_path text; v_id uuid;
BEGIN
  IF coalesce(notif_setting('abandoned_checkout_enabled'), 'true'::jsonb) <> 'true'::jsonb
     OR coalesce(notif_setting('abandoned_checkout_second_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN
    RETURN 0;
  END IF;
  v_delay := greatest(6, least(v_delay, 72));

  FOR r IN
    SELECT DISTINCT ON (ac.user_id, ac.event_id)
           ac.id, ac.user_id, ac.event_id, ac.event_date_id, ac.resume_path, ac.created_at,
           e.title, e.slug, e.image_url
      FROM abandoned_checkouts ac
      JOIN events e ON e.id = ac.event_id
      LEFT JOIN event_dates ed ON ed.id = ac.event_date_id
     WHERE ac.completed = false
       AND ac.reminder_sent = true
       AND ac.user_id IS NOT NULL
       AND ac.reminder_sent_at <= now() - make_interval(hours => v_delay)
       AND ac.reminder_sent_at >  now() - make_interval(hours => v_delay + 24)   -- never catch up on old carts
       AND EXISTS (SELECT 1 FROM notification_queue q WHERE q.dedupe_key = 'abandoned_checkout:' || ac.id || ':in_app')
       AND NOT EXISTS (SELECT 1 FROM notification_queue q
                        WHERE q.dedupe_key = 'abandoned_checkout2:' || ac.user_id || ':' || ac.event_id || ':in_app')
       AND NOT EXISTS (SELECT 1 FROM orders o
                        WHERE o.user_id = ac.user_id AND o.event_id = ac.event_id AND o.status = 'COMPLETED'
                          AND o.created_at >= ac.created_at - interval '1 day')
       AND e.deleted_at IS NULL
       AND upper(coalesce(e.status, '')) = 'PUBLISHED'
       AND (coalesce(e.is_permanent, false) OR e.date IS NULL
            OR coalesce(ed.date, e.date) >= (now() AT TIME ZONE coalesce(nullif(e.timezone, ''), 'Africa/Ouagadougou'))::date)
       AND upper(coalesce(ed.status, 'ACTIVE')) NOT IN ('SOLD_OUT', 'CANCELLED', 'CANCELED')
       AND EXISTS (SELECT 1 FROM ticket_types tt
                    WHERE tt.event_id = e.id AND coalesce(tt.sales_enabled, false) AND coalesce(tt.available, 0) > 0)
     ORDER BY ac.user_id, ac.event_id, ac.created_at DESC
     LIMIT 200
  LOOP
    BEGIN
      SELECT * INTO v_prefs FROM notif_effective_prefs(r.user_id);
      CONTINUE WHEN v_prefs IS NULL OR NOT v_prefs.order_updates;
      v_title := coalesce(nullif(trim(r.title), ''), 'votre événement');
      v_path := coalesce(nullif(trim(r.resume_path), ''), '/e/' || coalesce(nullif(trim(r.slug), ''), r.event_id::text));
      v_id := notif_enqueue(
        r.user_id, 'abandoned_checkout', 'Vos billets sont toujours là',
        'Il reste des places pour « ' || v_title || ' ». Terminez votre commande en 2 minutes.',
        v_path, 'Reprendre ma commande',
        jsonb_build_object('checkout_id', r.id, 'event_id', r.event_id, 'image_url', r.image_url,
                           'cta_label', 'Reprendre ma commande', 'reminder_number', 2),
        ARRAY['in_app','push'],
        'abandoned_checkout2:' || r.user_id || ':' || r.event_id, 'normal', now(), now() + interval '1 day');
      IF v_id IS NOT NULL THEN n := n + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'notif_enqueue_abandoned_checkouts_second skipped %: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.notif_enqueue_abandoned_checkouts_second() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('notification-abandoned-checkout-second-every-15-min', '*/15 * * * *',
                     'SELECT public.notif_enqueue_abandoned_checkouts_second();');

COMMIT;
