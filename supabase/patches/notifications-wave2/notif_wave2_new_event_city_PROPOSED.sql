-- notif_wave2_new_event_city_PROPOSED.sql — NOT APPLIED. Needs an explicit "apply" from Thierry.
-- Wave 2, item 2: « Nouveau à {Ville} » when an event is published and on sale in the city a person last bought in.
--   * City inferred from the person's most recent COMPLETED order (city of that order's event). No new data stored.
--   * Event: PUBLISHED, not deleted, not past, has a city, ticket sales on (sales_enabled type with available > 0),
--     published (published_date, else created_at) within the last new_event_city_lookback_hours (72).
--     Ticket sales stay a manual decision: an event with sales off never triggers this.
--   * Consent: types contains 'promotions_off' → excluded entirely. Push only when notification_preferences.push
--     is true (no row = true) — same rule as the admin promo since wave 1. Push off → in-app only.
--   * Promo caps: one promo push per 72h per person, shared between event_promo (admin) and new_event_city;
--     otherwise in-app only. Pushes scheduled inside 9h–20h Ouagadougou. One per event per person (dedupe).
--     At most promo_max_recipients (5000) per event. People already holding a ticket for the event are excluded.
--   * admin_send_event_promo: its 72h gap now also counts new_event_city pushes (only change to that function).
--   * New pg_cron job "notification-new-event-city-every-15-min" (plain SQL call, no secret).
-- No table or column changes. 2 setting rows. Rollback: notif_wave2_new_event_city_ROLLBACK.sql
BEGIN;

INSERT INTO public.notification_settings (key, value) VALUES
  ('new_event_city_enabled', 'true'::jsonb),
  ('new_event_city_lookback_hours', '72'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.notif_fr_price(p_amount numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT regexp_replace(round(p_amount)::bigint::text, '(\d)(?=(\d{3})+$)', '\1 ', 'g') || ' F CFA'
$function$;

-- p_dry_run = true: no writes, returns audience sizes per event.
CREATE OR REPLACE FUNCTION public.notif_enqueue_new_event_city(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gap int := coalesce((notif_setting('promo_min_gap_hours') #>> '{}')::int, 72);
  v_ws int := coalesce((notif_setting('promo_window_start') #>> '{}')::int, 9);
  v_we int := coalesce((notif_setting('promo_window_end') #>> '{}')::int, 20);
  v_max int := coalesce((notif_setting('promo_max_recipients') #>> '{}')::int, 5000);
  v_lookback int := coalesce((notif_setting('new_event_city_lookback_hours') #>> '{}')::int, 72);
  v_now_local timestamp := (now() AT TIME ZONE 'Africa/Ouagadougou');
  v_sched timestamptz; v_expires timestamptz; v_url text; v_title text; v_msg text; v_when text; v_place text;
  e record; r record; v_id uuid; v_channels text[];
  v_out jsonb := '[]'::jsonb; v_total int; v_push int; v_recent int; v_pushoff int; v_new int;
BEGIN
  IF coalesce(notif_setting('new_event_city_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;
  v_sched := CASE
    WHEN extract(hour FROM v_now_local) < v_ws THEN (date_trunc('day', v_now_local) + make_interval(hours => v_ws)) AT TIME ZONE 'Africa/Ouagadougou'
    WHEN extract(hour FROM v_now_local) >= v_we THEN (date_trunc('day', v_now_local) + interval '1 day' + make_interval(hours => v_ws)) AT TIME ZONE 'Africa/Ouagadougou'
    ELSE now() END;

  FOR e IN
    SELECT ev.id, ev.title, ev.slug, trim(ev.city) AS city, ev.date, ev.time, ev.image_url,
           coalesce(nullif(ev.timezone, ''), 'Africa/Ouagadougou') AS tz,
           coalesce((SELECT name FROM venues WHERE id = ev.venue_id), nullif(trim(ev.venue), ''), ev.location) AS place,
           (SELECT min(tt.price) FROM ticket_types tt
             WHERE tt.event_id = ev.id AND coalesce(tt.sales_enabled, false) AND coalesce(tt.available, 0) > 0
               AND tt.price > 0) AS min_price
      FROM events ev
     WHERE upper(coalesce(ev.status, '')) = 'PUBLISHED' AND ev.deleted_at IS NULL
       AND nullif(trim(ev.city), '') IS NOT NULL
       AND NOT coalesce(ev.is_permanent, false)
       AND ev.date >= (now() AT TIME ZONE coalesce(nullif(ev.timezone, ''), 'Africa/Ouagadougou'))::date
       AND coalesce(ev.published_date, ev.created_at) > now() - make_interval(hours => v_lookback)
       AND EXISTS (SELECT 1 FROM ticket_types tt
                    WHERE tt.event_id = ev.id AND coalesce(tt.sales_enabled, false) AND coalesce(tt.available, 0) > 0)
     ORDER BY coalesce(ev.published_date, ev.created_at)
  LOOP
    v_total := 0; v_push := 0; v_recent := 0; v_pushoff := 0; v_new := 0;
    v_url := '/e/' || coalesce(nullif(e.slug, ''), e.id::text);
    v_expires := least(now() + interval '7 days', ((e.date + interval '1 day')::timestamp AT TIME ZONE e.tz));
    v_when := notif_fr_date(e.date) || coalesce(' à ' || nullif(notif_fr_time(e.time), ''), '');
    v_title := 'Nouveau à ' || e.city || ' : ' || coalesce(nullif(trim(e.title), ''), 'un événement');
    v_msg := trim(e.title) || ', ' || v_when || coalesce(' · ' || nullif(trim(e.place), ''), '') || '. '
             || CASE WHEN e.min_price IS NOT NULL THEN 'Billets dès ' || notif_fr_price(e.min_price) || '.'
                     ELSE 'Réservez vos places sur Temba.' END;
    FOR r IN
      WITH last_city AS (
        SELECT DISTINCT ON (o.user_id) o.user_id, lower(trim(ev2.city)) AS city
          FROM orders o JOIN events ev2 ON ev2.id = o.event_id
         WHERE o.status = 'COMPLETED' AND o.user_id IS NOT NULL AND nullif(trim(ev2.city), '') IS NOT NULL
         ORDER BY o.user_id, o.created_at DESC
      )
      SELECT lc.user_id,
             coalesce(np.push, true) AS push_on,
             EXISTS (SELECT 1 FROM notification_queue q
                      WHERE q.user_id = lc.user_id AND q.delivery_method = 'push'
                        AND q.metadata->>'kind' IN ('event_promo', 'new_event_city')
                        AND q.created_at > now() - make_interval(hours => v_gap)
                        AND q.status IN ('pending', 'sent')) AS recent_promo_push
        FROM last_city lc
        JOIN profiles p ON p.user_id = lc.user_id
        LEFT JOIN notification_preferences np ON np.user_id = lc.user_id
       WHERE lc.city = lower(e.city)
         AND upper(coalesce(p.status, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED', 'DELETED')
         AND NOT coalesce('promotions_off' = ANY(np.types), false)
         AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.event_id = e.id AND t.user_id = lc.user_id)
         AND NOT EXISTS (SELECT 1 FROM notification_queue q WHERE q.dedupe_key = 'newcity:' || e.id || ':' || lc.user_id || ':in_app')
       ORDER BY lc.user_id
       LIMIT v_max
    LOOP
      v_total := v_total + 1;
      IF NOT r.push_on THEN v_pushoff := v_pushoff + 1; v_channels := ARRAY['in_app'];
      ELSIF r.recent_promo_push THEN v_recent := v_recent + 1; v_channels := ARRAY['in_app'];
      ELSE v_push := v_push + 1; v_channels := ARRAY['in_app', 'push'];
      END IF;
      CONTINUE WHEN p_dry_run;
      v_id := notif_enqueue(r.user_id, 'new_event_city', v_title, v_msg, v_url, 'Voir l''événement',
                jsonb_build_object('event_id', e.id, 'image_url', e.image_url, 'cta_label', 'Voir l''événement', 'city', e.city),
                v_channels, 'newcity:' || e.id || ':' || r.user_id, 'normal', v_sched, v_expires);
      IF v_id IS NOT NULL THEN v_new := v_new + 1; END IF;
    END LOOP;
    v_out := v_out || jsonb_build_array(jsonb_build_object('event_id', e.id, 'city', e.city, 'recipients', v_total,
               'push', v_push, 'in_app_only_recent_promo', v_recent, 'in_app_only_push_off', v_pushoff, 'enqueued', v_new));
  END LOOP;
  RETURN jsonb_build_object('enabled', true, 'dry_run', p_dry_run, 'scheduled_for', v_sched, 'events', v_out);
END $function$;
REVOKE ALL ON FUNCTION public.notif_enqueue_new_event_city(boolean) FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('notification-new-event-city-every-15-min', '*/15 * * * *',
                     'SELECT public.notif_enqueue_new_event_city();');

-- admin_send_event_promo: identical to the live version except the 72h gap counts new_event_city too.
CREATE OR REPLACE FUNCTION public.admin_send_event_promo(p_event_id uuid, p_title text, p_message text, p_push boolean DEFAULT false, p_audience text DEFAULT 'all'::text, p_exclude_buyers boolean DEFAULT true, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  e record;
  v_audience_mode text := coalesce(notif_setting('promo_push_audience') #>> '{}', 'push_enabled');
  v_gap int := coalesce((notif_setting('promo_min_gap_hours') #>> '{}')::int, 72);
  v_ws int := coalesce((notif_setting('promo_window_start') #>> '{}')::int, 9);
  v_we int := coalesce((notif_setting('promo_window_end') #>> '{}')::int, 20);
  v_max int := coalesce((notif_setting('promo_max_recipients') #>> '{}')::int, 5000);
  v_now_local timestamp := (now() AT TIME ZONE 'Africa/Ouagadougou');
  v_sched timestamptz;
  v_expires timestamptz;
  v_url text;
  r record;
  v_total int := 0; v_push int := 0; v_push_skipped_consent int := 0; v_push_skipped_recent int := 0;
  v_enqueued int := 0; v_dupes int := 0; v_id uuid; v_channels text[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT coalesce(public.is_admin(auth.uid()), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF coalesce(notif_setting('event_promo_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN
    RAISE EXCEPTION 'event promo disabled' USING ERRCODE = 'P0001', HINT = 'notification_settings.event_promo_enabled';
  END IF;
  IF p_title IS NULL OR length(trim(p_title)) = 0 OR length(p_title) > 80
     OR p_message IS NULL OR length(trim(p_message)) = 0 OR length(p_message) > 240 THEN
    RAISE EXCEPTION 'invalid copy (title 1–80, message 1–240 characters)' USING ERRCODE = '22023';
  END IF;
  IF p_audience NOT IN ('all', 'city') THEN
    RAISE EXCEPTION 'invalid audience' USING ERRCODE = '22023';
  END IF;

  SELECT ev.id, ev.title, ev.slug, ev.city, ev.date, ev.time, ev.image_url, ev.status, ev.deleted_at,
         coalesce(ev.is_permanent, false) AS is_permanent,
         coalesce(nullif(ev.timezone, ''), 'Africa/Ouagadougou') AS tz,
         EXISTS (SELECT 1 FROM ticket_types tt WHERE tt.event_id = ev.id AND coalesce(tt.sales_enabled, false)) AS on_sale
    INTO e FROM events ev WHERE ev.id = p_event_id;
  IF NOT FOUND OR e.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'P0002'; END IF;
  IF upper(coalesce(e.status, '')) <> 'PUBLISHED' THEN
    RAISE EXCEPTION 'event not published' USING ERRCODE = 'P0001';
  END IF;
  IF NOT e.is_permanent AND e.date IS NOT NULL AND e.date < (now() AT TIME ZONE e.tz)::date THEN
    RAISE EXCEPTION 'event is in the past' USING ERRCODE = 'P0001';
  END IF;
  IF NOT e.on_sale THEN
    RAISE EXCEPTION 'ticket sales are off for this event' USING ERRCODE = 'P0001';
  END IF;
  IF p_audience = 'city' AND nullif(trim(e.city), '') IS NULL THEN
    RAISE EXCEPTION 'event has no city' USING ERRCODE = '22023';
  END IF;

  -- Promo pushes only inside the daily window (local time; Ouagadougou is UTC+0 all year).
  v_sched := CASE
    WHEN extract(hour FROM v_now_local) < v_ws THEN (date_trunc('day', v_now_local) + make_interval(hours => v_ws)) AT TIME ZONE 'Africa/Ouagadougou'
    WHEN extract(hour FROM v_now_local) >= v_we THEN (date_trunc('day', v_now_local) + interval '1 day' + make_interval(hours => v_ws)) AT TIME ZONE 'Africa/Ouagadougou'
    ELSE now() END;
  v_expires := CASE WHEN e.is_permanent OR e.date IS NULL THEN now() + interval '3 days'
                    ELSE least(now() + interval '7 days', ((e.date + interval '1 day')::timestamp AT TIME ZONE e.tz)) END;
  v_url := CASE WHEN nullif(e.slug, '') IS NOT NULL THEN '/e/' || e.slug ELSE '/e/' || e.id::text END;

  FOR r IN
    WITH aud AS (
      SELECT DISTINCT p.user_id
        FROM profiles p
       WHERE p.user_id IS NOT NULL
         AND upper(coalesce(p.status, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED', 'DELETED')
         AND (p_audience = 'all' OR EXISTS (
               SELECT 1 FROM orders o JOIN events ev2 ON ev2.id = o.event_id
                WHERE o.user_id = p.user_id AND o.status = 'COMPLETED'
                  AND lower(trim(ev2.city)) = lower(trim(e.city))))
         AND NOT (p_exclude_buyers AND EXISTS (
               SELECT 1 FROM tickets t WHERE t.event_id = e.id AND t.user_id = p.user_id))
    )
    SELECT aud.user_id,
           coalesce(np.push, true) AS push_on,
           coalesce('promotions' = ANY(np.types), false) AS promo_opt_in,
           coalesce('promotions_off' = ANY(np.types), false) AS promo_opted_out,
           EXISTS (SELECT 1 FROM notification_queue q
                    WHERE q.user_id = aud.user_id AND q.delivery_method = 'push'
                      AND q.metadata->>'kind' IN ('event_promo', 'new_event_city')
                      AND q.created_at > now() - make_interval(hours => v_gap)
                      AND q.status IN ('pending', 'sent', 'retry', 'processing')) AS recent_promo_push
      FROM aud LEFT JOIN notification_preferences np ON np.user_id = aud.user_id
     ORDER BY aud.user_id
     LIMIT v_max
  LOOP
    v_total := v_total + 1;
    v_channels := ARRAY['in_app'];
    IF p_push THEN
      IF NOT r.push_on OR r.promo_opted_out
         OR (v_audience_mode = 'promotions_opt_in' AND NOT r.promo_opt_in) THEN
        v_push_skipped_consent := v_push_skipped_consent + 1;
      ELSIF r.recent_promo_push THEN
        v_push_skipped_recent := v_push_skipped_recent + 1;
      ELSE
        v_channels := ARRAY['in_app', 'push'];
        v_push := v_push + 1;
      END IF;
    END IF;
    CONTINUE WHEN p_dry_run;
    v_id := notif_enqueue(
      r.user_id, 'event_promo', trim(p_title), trim(p_message), v_url, 'Voir l''événement',
      jsonb_build_object('event_id', e.id, 'image_url', e.image_url, 'cta_label', 'Voir l''événement',
                         'sent_by', auth.uid(), 'audience', p_audience),
      v_channels, 'promo:' || e.id::text || ':' || r.user_id::text, 'normal', v_sched, v_expires);
    IF v_id IS NULL THEN v_dupes := v_dupes + 1; ELSE v_enqueued := v_enqueued + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'dry_run', p_dry_run, 'recipients', v_total, 'push_eligible', v_push,
    'push_skipped_consent', v_push_skipped_consent, 'push_skipped_recent', v_push_skipped_recent,
    'enqueued', v_enqueued, 'already_received', v_dupes, 'capped_at', v_max,
    'push_audience_mode', v_audience_mode, 'scheduled_for', v_sched);
END $function$
;

COMMIT;
