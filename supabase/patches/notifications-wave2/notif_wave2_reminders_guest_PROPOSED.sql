-- notif_wave2_reminders_guest_PROPOSED.sql — NOT APPLIED. Needs an explicit "apply" from Thierry.
-- Wave 2, item 3: reminders upgrade.
--   * Copy: « Votre billet et son QR sont dans Mes billets, même sans connexion. »
--   * Exact-ticket deep link: when the person holds exactly one ticket for that date, metadata.ticket_id is set.
--     The mobile push handler (already live) opens /ticket/<id>; the inbox does the same after the mobile PR.
--     action_url stays /profile/my-tickets because the website has no /ticket/<id> page (e-mail links stay valid).
--     Several tickets for the same date → Mes billets (they see them all).
--   * Event image: image_url was already in metadata (push big picture); the worker PR adds it to the e-mail.
--   * Guest buyers (orders.user_id IS NULL, real checkout e-mail): one transactional e-mail 24h before, linking to
--     https://tembas.com/find-tickets (no token minted in SQL). No push, no in-app (they have no account).
--     Skipped when a Temba account with the same e-mail already got the member reminder for that date.
--   * notif_claim_batch: rows without a notifications row (guest e-mails) read title/message/action_url and the
--     address from queue metadata; guest daily e-mail cap counted per address.
--   * notif_fr_time: "00:30" rendered "h30" (ltrim of every 0); now "0h30".
-- No table or column changes. 1 setting row added. Rollback: notif_wave2_reminders_guest_ROLLBACK.sql
BEGIN;

INSERT INTO public.notification_settings (key, value) VALUES
  ('guest_email_reminders_enabled', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.notif_fr_time(p_time text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN p_time ~ '^\s*\d{1,2}:\d{2}' THEN
    (split_part(trim(p_time), ':', 1)::int)::text || 'h' ||
    CASE WHEN substr(split_part(trim(p_time), ':', 2), 1, 2) = '00' THEN '' ELSE substr(split_part(trim(p_time), ':', 2), 1, 2) END
  END
$function$;

-- Guest e-mail: one queue row, no notifications row (guests have no inbox). Dedupe on <base>:email.
CREATE OR REPLACE FUNCTION public.notif_enqueue_guest_email(
  p_email text, p_kind text, p_title text, p_message text, p_action_url text,
  p_metadata jsonb, p_dedupe_base text, p_scheduled_for timestamptz DEFAULT now(), p_expires_at timestamptz DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_meta jsonb; v_id uuid;
BEGIN
  IF v_email = '' OR v_email NOT LIKE '%_@_%' OR v_email LIKE '%@temba.temp' OR p_dedupe_base IS NULL THEN
    RETURN NULL;
  END IF;
  v_meta := coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
              'kind', p_kind, 'guest', true, 'to_email', v_email, 'title', p_title, 'message', p_message,
              'action_url', p_action_url, 'dedupe_base', p_dedupe_base, 'source', 'notif_p2')
            || CASE WHEN p_expires_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('expires_at', p_expires_at) END;
  INSERT INTO notification_queue (notification_id, user_id, delivery_method, status, scheduled_for, dedupe_key, metadata)
  VALUES (NULL, NULL, 'email', 'pending', coalesce(p_scheduled_for, now()), p_dedupe_base || ':email', v_meta)
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END $function$;
REVOKE ALL ON FUNCTION public.notif_enqueue_guest_email(text, text, text, text, text, jsonb, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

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
         coalesce(n.title, l.metadata->>'title'), coalesce(n.message, l.metadata->>'message'),
         coalesce(n.action_url, l.metadata->>'action_url'), coalesce(n.priority, l.metadata->>'priority'),
         coalesce(n.metadata, '{}'::jsonb) || coalesce(l.metadata, '{}'::jsonb),
         CASE WHEN coalesce(l.user_id, n.user_id) IS NULL THEN l.metadata->>'to_email' ELSE u.email::text END,
         (SELECT to_jsonb(p) FROM notif_effective_prefs(coalesce(l.user_id, n.user_id)) p),
         (SELECT count(*)::int FROM notification_queue s WHERE s.user_id = coalesce(l.user_id, n.user_id) AND s.delivery_method = 'push'  AND s.status = 'sent' AND s.sent_at > now() - interval '24 hours'),
         CASE WHEN coalesce(l.user_id, n.user_id) IS NULL THEN
           (SELECT count(*)::int FROM notification_queue s WHERE s.user_id IS NULL AND s.delivery_method = 'email' AND s.status = 'sent'
               AND s.sent_at > now() - interval '24 hours' AND s.metadata->>'to_email' = l.metadata->>'to_email')
         ELSE
           (SELECT count(*)::int FROM notification_queue s WHERE s.user_id = coalesce(l.user_id, n.user_id) AND s.delivery_method = 'email' AND s.status = 'sent' AND s.sent_at > now() - interval '24 hours')
         END
  FROM locked l
  LEFT JOIN notifications n ON n.id = l.notification_id
  LEFT JOIN auth.users u ON u.id = coalesce(l.user_id, n.user_id);
END $function$;

CREATE OR REPLACE FUNCTION public.notif_enqueue_event_reminders()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record; v24 int := 0; v2 int := 0; vg int := 0; v_title text; v_msg text; v_when text; v_id uuid; v_today boolean;
  v_meta jsonb;
  c_qr constant text := 'Votre billet et son QR sont dans Mes billets, même sans connexion.';
  c_qr_guest constant text := 'Votre billet et son QR sont dans votre e-mail de confirmation. Vous pouvez aussi les retrouver sur Temba avec cette adresse e-mail.';
BEGIN
  IF coalesce(notif_setting('reminders_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;

  -- 1) Members (tickets linked to an account): in-app + push + e-mail at 24h, in-app + push at 2h.
  FOR r IN
    WITH occ AS (
      SELECT DISTINCT ON (t.user_id, t.event_id, coalesce(ed.date, e.date))
             t.user_id, t.event_id, e.title, e.image_url, coalesce(v.name, nullif(e.venue, ''), e.location) AS place,
             coalesce(ed.date, e.date) AS occ_date,
             coalesce(nullif(ed.start_time, ''), e.time) AS occ_time,
             coalesce(nullif(e.timezone, ''), 'Africa/Ouagadougou') AS tz,
             t.event_date_id, t.id AS first_ticket_id,
             count(*) OVER (PARTITION BY t.user_id, t.event_id, coalesce(ed.date, e.date)) AS n_tickets,
             min(t.created_at) OVER (PARTITION BY t.user_id, t.event_id, coalesce(ed.date, e.date)) AS first_ticket_at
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
    v_today := (now() AT TIME ZONE r.tz)::date = r.occ_date;
    v_meta := jsonb_build_object('event_id', r.event_id, 'event_date_id', r.event_date_id, 'occurrence_date', r.occ_date,
                                 'starts_at', r.starts_at, 'image_url', r.image_url, 'cta_label', 'Voir mes billets',
                                 'tickets_count', r.n_tickets)
              || CASE WHEN r.n_tickets = 1 THEN jsonb_build_object('ticket_id', r.first_ticket_id) ELSE '{}'::jsonb END;
    -- 24h window: [start-24h, start-12h), ticket held for at least 1h
    IF now() >= r.starts_at - interval '24 hours' AND now() < r.starts_at - interval '12 hours'
       AND r.first_ticket_at < now() - interval '1 hour' THEN
      v_title := CASE WHEN v_today THEN 'C''est aujourd''hui : ' ELSE 'C''est demain : ' END || r.title;
      v_msg := CASE WHEN v_today THEN 'Rendez-vous aujourd''hui à ' ELSE 'Rendez-vous demain à ' END
               || v_when || coalesce(' · ' || nullif(trim(r.place), ''), '') || '. ' || c_qr;
      v_id := notif_enqueue(r.user_id, 'event_reminder_24h', v_title, v_msg, '/profile/my-tickets', 'Voir mes billets',
                v_meta || jsonb_build_object('email_subject', 'Rappel : ' || r.title || ', ' || CASE WHEN v_today THEN 'aujourd''hui' ELSE 'demain' END || ' à ' || v_when),
                ARRAY['in_app','push','email'],
                'reminder24:' || r.user_id || ':' || r.event_id || ':' || r.occ_date, 'normal', now(), r.starts_at);
      IF v_id IS NOT NULL THEN v24 := v24 + 1; END IF;
    END IF;
    -- 2h window: [start-2h, start-30min), ticket held for at least 30 min
    IF now() >= r.starts_at - interval '2 hours' AND now() < r.starts_at - interval '30 minutes'
       AND r.first_ticket_at < now() - interval '30 minutes' THEN
      v_title := 'C''est bientôt : ' || r.title;
      v_msg := r.title || ' commence aujourd''hui à ' || v_when || coalesce(' · ' || nullif(trim(r.place), ''), '')
               || '. ' || c_qr;
      v_id := notif_enqueue(r.user_id, 'event_reminder_2h', v_title, v_msg, '/profile/my-tickets', 'Voir mes billets',
                v_meta, ARRAY['in_app','push'],
                'reminder2:' || r.user_id || ':' || r.event_id || ':' || r.occ_date, 'high', now(), r.starts_at);
      IF v_id IS NOT NULL THEN v2 := v2 + 1; END IF;
    END IF;
  END LOOP;

  -- 2) Guest buyers (no account): one transactional e-mail at 24h to the checkout address.
  IF coalesce(notif_setting('guest_email_reminders_enabled'), 'false'::jsonb) = 'true'::jsonb THEN
    FOR r IN
      WITH g AS (
        SELECT lower(trim(o.guest_email)) AS email, t.event_id, e.title, e.image_url,
               coalesce(v.name, nullif(e.venue, ''), e.location) AS place,
               coalesce(ed.date, e.date) AS occ_date,
               coalesce(nullif(ed.start_time, ''), e.time) AS occ_time,
               coalesce(nullif(e.timezone, ''), 'Africa/Ouagadougou') AS tz,
               t.event_date_id, o.id AS order_id, o.created_at AS ordered_at
          FROM orders o
          JOIN tickets t ON t.order_id = o.id
          JOIN events e ON e.id = t.event_id
          LEFT JOIN event_dates ed ON ed.id = t.event_date_id
          LEFT JOIN venues v ON v.id = e.venue_id
         WHERE o.user_id IS NULL
           AND o.status = 'COMPLETED'
           AND nullif(trim(o.guest_email), '') IS NOT NULL
           AND lower(trim(o.guest_email)) NOT LIKE '%@temba.temp'
           AND t.user_id IS NULL                       -- claimed/transferred tickets get the member reminder
           AND t.status IN ('VALID', 'ACTIVE')
           AND e.deleted_at IS NULL
           AND upper(coalesce(e.status, '')) NOT IN ('CANCELLED', 'CANCELED', 'DRAFT', 'REJECTED')
           AND coalesce(ed.status, 'active') NOT IN ('cancelled', 'CANCELLED')
           AND NOT (coalesce(e.is_permanent, false) AND t.event_date_id IS NULL)
           AND coalesce(ed.date, e.date) BETWEEN current_date - 1 AND current_date + 2
           AND coalesce(nullif(ed.start_time, ''), e.time) ~ '^\s*\d{1,2}:\d{2}'
      ), occ AS (
        SELECT DISTINCT ON (email, event_id, occ_date) *,
               min(ordered_at) OVER (PARTITION BY email, event_id, occ_date) AS first_order_at
          FROM g ORDER BY email, event_id, occ_date, ordered_at
      )
      SELECT occ.*, ((occ.occ_date + substring(trim(occ.occ_time) FROM '^\d{1,2}:\d{2}')::time) AT TIME ZONE occ.tz) AS starts_at
        FROM occ
    LOOP
      CONTINUE WHEN NOT (now() >= r.starts_at - interval '24 hours' AND now() < r.starts_at - interval '12 hours'
                         AND r.first_order_at < now() - interval '1 hour');
      -- Same person with an account already reminded for this date → no second e-mail.
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM auth.users u JOIN notification_queue q
            ON q.dedupe_key = 'reminder24:' || u.id || ':' || r.event_id || ':' || r.occ_date || ':email'
         WHERE lower(u.email) = r.email);
      v_when := notif_fr_time(r.occ_time);
      v_today := (now() AT TIME ZONE r.tz)::date = r.occ_date;
      v_title := CASE WHEN v_today THEN 'C''est aujourd''hui : ' ELSE 'C''est demain : ' END || r.title;
      v_msg := CASE WHEN v_today THEN 'Rendez-vous aujourd''hui à ' ELSE 'Rendez-vous demain à ' END
               || v_when || coalesce(' · ' || nullif(trim(r.place), ''), '') || '. ' || c_qr_guest;
      v_id := notif_enqueue_guest_email(r.email, 'event_reminder_24h', v_title, v_msg, '/find-tickets',
                jsonb_build_object('event_id', r.event_id, 'event_date_id', r.event_date_id, 'occurrence_date', r.occ_date,
                                   'order_id', r.order_id, 'starts_at', r.starts_at, 'image_url', r.image_url,
                                   'cta_label', 'Retrouver mes billets',
                                   'email_subject', 'Rappel : ' || r.title || ', ' || CASE WHEN v_today THEN 'aujourd''hui' ELSE 'demain' END || ' à ' || v_when),
                'guestreminder24:' || md5(r.email) || ':' || r.event_id || ':' || r.occ_date, now(), r.starts_at);
      IF v_id IS NOT NULL THEN vg := vg + 1; END IF;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('enabled', true, 'created_24h', v24, 'created_2h', v2, 'created_guest_24h', vg);
END $function$;

COMMIT;
