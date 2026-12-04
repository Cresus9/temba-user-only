-- notif_wave2_reminders_guest_ROLLBACK.sql — restores the live definitions saved on 2026-12-04 (before wave 2).
-- Pending guest e-mail rows are cancelled first so the old notif_claim_batch never sees a row without a notifications row.
BEGIN;
UPDATE public.notification_queue SET status = 'cancelled', processed_at = now(), error_message = 'wave2_rollback' WHERE status = 'pending' AND notification_id IS NULL AND metadata->>'guest' = 'true';
CREATE OR REPLACE FUNCTION public.notif_fr_time(p_time text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN p_time ~ '^\s*\d{1,2}:\d{2}' THEN
    ltrim(split_part(trim(p_time), ':', 1), '0') || 'h' ||
    CASE WHEN substr(split_part(trim(p_time), ':', 2), 1, 2) = '00' THEN '' ELSE substr(split_part(trim(p_time), ':', 2), 1, 2) END
  END
$function$
;
CREATE OR REPLACE FUNCTION public.notif_claim_batch(p_limit integer DEFAULT 50)
 RETURNS TABLE(queue_id uuid, notification_id uuid, delivery_method text, user_id uuid, retry_count integer, max_retries integer, title text, message text, action_url text, priority text, metadata jsonb, email text, prefs jsonb, push_sent_24h integer, email_sent_24h integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_mode text := coalesce(notif_setting('worker_mode') #>> '{}', 'off');
  v_cutover timestamptz := coalesce((notif_setting('cutover_at') #>> '{}')::timestamptz, now());
  v_tests jsonb := coalesce(notif_setting('test_user_ids'), '[]'::jsonb);
BEGIN
  IF v_mode NOT IN ('test_only','live') THEN RETURN; END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT q.id FROM notification_queue q
    LEFT JOIN notifications n0 ON n0.id = q.notification_id
    WHERE q.status = 'pending'
      AND q.scheduled_for <= now()
      AND q.created_at >= v_cutover
      AND (q.locked_at IS NULL OR q.locked_at < now() - interval '10 minutes')
      AND (v_mode = 'live' OR v_tests ? coalesce(q.user_id, n0.user_id)::text)
    ORDER BY q.scheduled_for
    LIMIT greatest(1, least(p_limit, 200))
    FOR UPDATE OF q SKIP LOCKED
  ), locked AS (
    UPDATE notification_queue q SET locked_at = now()
    FROM picked WHERE q.id = picked.id
    RETURNING q.*
  )
  SELECT l.id, l.notification_id, l.delivery_method, coalesce(l.user_id, n.user_id), l.retry_count, l.max_retries,
         n.title, n.message, n.action_url, n.priority,
         coalesce(n.metadata, '{}'::jsonb) || coalesce(l.metadata, '{}'::jsonb),
         u.email::text,
         (SELECT to_jsonb(p) FROM notif_effective_prefs(coalesce(l.user_id, n.user_id)) p),
         (SELECT count(*)::int FROM notification_queue s WHERE s.user_id = coalesce(l.user_id, n.user_id) AND s.delivery_method = 'push'  AND s.status = 'sent' AND s.sent_at > now() - interval '24 hours'),
         (SELECT count(*)::int FROM notification_queue s WHERE s.user_id = coalesce(l.user_id, n.user_id) AND s.delivery_method = 'email' AND s.status = 'sent' AND s.sent_at > now() - interval '24 hours')
  FROM locked l
  LEFT JOIN notifications n ON n.id = l.notification_id
  LEFT JOIN auth.users u ON u.id = coalesce(l.user_id, n.user_id);
END $function$
;
CREATE OR REPLACE FUNCTION public.notif_enqueue_event_reminders()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record; v24 int := 0; v2 int := 0; v_title text; v_msg text; v_when text; v_id uuid;
BEGIN
  IF coalesce(notif_setting('reminders_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;

  FOR r IN
    WITH occ AS (
      SELECT DISTINCT ON (t.user_id, t.event_id, coalesce(ed.date, e.date))
             t.user_id, t.event_id, e.title, e.image_url, coalesce(v.name, nullif(e.venue, ''), e.location) AS place,
             coalesce(ed.date, e.date) AS occ_date,
             coalesce(nullif(ed.start_time, ''), e.time) AS occ_time,
             coalesce(nullif(e.timezone, ''), 'Africa/Ouagadougou') AS tz,
             t.event_date_id, min(t.created_at) OVER (PARTITION BY t.user_id, t.event_id, coalesce(ed.date, e.date)) AS first_ticket_at
        FROM tickets t
        JOIN events e ON e.id = t.event_id
        LEFT JOIN event_dates ed ON ed.id = t.event_date_id
        LEFT JOIN venues v ON v.id = e.venue_id
       WHERE t.status IN ('VALID', 'ACTIVE')
         AND t.user_id IS NOT NULL
         AND e.deleted_at IS NULL
         AND upper(coalesce(e.status, '')) NOT IN ('CANCELLED', 'CANCELED', 'DRAFT', 'REJECTED')
         AND coalesce(ed.status, 'active') NOT IN ('cancelled', 'CANCELLED')
         AND NOT (coalesce(e.is_permanent, false) AND t.event_date_id IS NULL)   -- open-dated attraction tickets: no visit date
         AND coalesce(ed.date, e.date) BETWEEN current_date - 1 AND current_date + 2
         AND coalesce(nullif(ed.start_time, ''), e.time) ~ '^\s*\d{1,2}:\d{2}'
       ORDER BY t.user_id, t.event_id, coalesce(ed.date, e.date), t.created_at
    )
    SELECT occ.*, ((occ.occ_date + substring(trim(occ.occ_time) FROM '^\d{1,2}:\d{2}')::time) AT TIME ZONE occ.tz) AS starts_at
      FROM occ
  LOOP
    v_when := notif_fr_time(r.occ_time);
    -- 24h window: [start-24h, start-12h), ticket held for at least 1h
    IF now() >= r.starts_at - interval '24 hours' AND now() < r.starts_at - interval '12 hours'
       AND r.first_ticket_at < now() - interval '1 hour' THEN
      v_title := CASE WHEN (now() AT TIME ZONE r.tz)::date = r.occ_date THEN 'C''est aujourd''hui : ' ELSE 'C''est demain : ' END || r.title;
      v_msg := CASE WHEN (now() AT TIME ZONE r.tz)::date = r.occ_date THEN 'Rendez-vous aujourd''hui à ' ELSE 'Rendez-vous demain à ' END
               || v_when || coalesce(' · ' || nullif(trim(r.place), ''), '')
               || '. Vos billets sont dans Mes billets, prêts à être scannés à l''entrée.';
      v_id := notif_enqueue(r.user_id, 'event_reminder_24h', v_title, v_msg, '/profile/my-tickets', 'Voir mes billets',
                jsonb_build_object('event_id', r.event_id, 'event_date_id', r.event_date_id, 'occurrence_date', r.occ_date,
                                   'starts_at', r.starts_at, 'image_url', r.image_url, 'cta_label', 'Voir mes billets',
                                   'email_subject', 'Rappel : ' || r.title || ', ' || CASE WHEN (now() AT TIME ZONE r.tz)::date = r.occ_date THEN 'aujourd''hui' ELSE 'demain' END || ' à ' || v_when),
                ARRAY['in_app','push','email'],
                'reminder24:' || r.user_id || ':' || r.event_id || ':' || r.occ_date, 'normal', now(), r.starts_at);
      IF v_id IS NOT NULL THEN v24 := v24 + 1; END IF;
    END IF;
    -- 2h window: [start-2h, start-30min), ticket held for at least 30 min
    IF now() >= r.starts_at - interval '2 hours' AND now() < r.starts_at - interval '30 minutes'
       AND r.first_ticket_at < now() - interval '30 minutes' THEN
      v_title := 'C''est bientôt : ' || r.title;
      v_msg := r.title || ' commence aujourd''hui à ' || v_when || coalesce(' · ' || nullif(trim(r.place), ''), '')
               || '. Gardez votre billet à portée de main.';
      v_id := notif_enqueue(r.user_id, 'event_reminder_2h', v_title, v_msg, '/profile/my-tickets', 'Voir mes billets',
                jsonb_build_object('event_id', r.event_id, 'event_date_id', r.event_date_id, 'occurrence_date', r.occ_date,
                                   'starts_at', r.starts_at, 'image_url', r.image_url, 'cta_label', 'Voir mes billets'),
                ARRAY['in_app','push'],
                'reminder2:' || r.user_id || ':' || r.event_id || ':' || r.occ_date, 'high', now(), r.starts_at);
      IF v_id IS NOT NULL THEN v2 := v2 + 1; END IF;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('enabled', true, 'created_24h', v24, 'created_2h', v2);
END $function$
;
DROP FUNCTION IF EXISTS public.notif_enqueue_guest_email(text, text, text, text, text, jsonb, text, timestamptz, timestamptz);
DELETE FROM public.notification_settings WHERE key = 'guest_email_reminders_enabled';
COMMIT;
