-- notif_wave2_event_changes_PROPOSED.sql — NOT APPLIED. Needs an explicit "apply" from Thierry.
-- REQUIRES notif_wave2_reminders_guest_PROPOSED.sql first (guest e-mail helper + notif_claim_batch fallback).
-- Wave 2, item 10: alert ticket holders when an event (or one date of a multi-date event) changes or is cancelled.
--   * events: date / time / place (venue name, venue text or location) change while PUBLISHED → kind event_changed.
--     PUBLISHED → CANCELLED → kind event_cancelled.
--   * event_dates: date / start_time change → event_changed; status → cancelled → event_cancelled, for that date only.
--   * Members holding a VALID/ACTIVE ticket: in-app now; push + e-mail 10 minutes later (priority high).
--     Guest buyers (no account, real checkout e-mail): e-mail 10 minutes later, link /find-tickets.
--   * Several edits in a row: pending push/e-mail of an older change for the same event/date are cancelled
--     (superseded), so people get one message with the final details. Same final details twice → deduped.
--   * Cancellation also cancels pending reminders for that event/date.
--   * Worker (PR): event_changed / event_cancelled skip daily caps, still wait for the end of quiet hours (22h–7h).
--   * Past events, drafts and deleted events never alert. Any error inside is caught: an event edit never fails
--     because of notifications.
--   * Kill switches: event_change_alerts_enabled = true; event_cancel_alerts_enabled = FALSE until Thierry approves
--     the cancellation wording (decision D10).
-- No table or column changes. 2 setting rows, 2 functions + 1 helper, 2 triggers. Rollback: notif_wave2_event_changes_ROLLBACK.sql
BEGIN;

INSERT INTO public.notification_settings (key, value) VALUES
  ('event_change_alerts_enabled', 'true'::jsonb),
  ('event_cancel_alerts_enabled', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Fan-out to holders of one event (optionally one event date).
CREATE OR REPLACE FUNCTION public.notif_enqueue_event_update(
  p_event_id uuid, p_event_date_id uuid, p_kind text, p_title text, p_message text, p_guest_message text,
  p_email_subject text, p_signature text, p_expires_at timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record; v_members int := 0; v_guests int := 0; v_id uuid; v_image text; v_scope text;
  v_sched timestamptz := now() + interval '10 minutes';
BEGIN
  v_scope := p_event_id::text || ':' || coalesce(p_event_date_id::text, 'all');
  SELECT image_url INTO v_image FROM events WHERE id = p_event_id;

  -- Supersede older pending deliveries for the same event/date (and pending reminders on cancellation).
  UPDATE notification_queue q SET status = 'cancelled', processed_at = now(), error_message = 'superseded'
   WHERE q.status = 'pending' AND q.delivery_method IN ('push', 'email')
     AND q.metadata->>'event_id' = p_event_id::text
     AND (p_event_date_id IS NULL OR q.metadata->>'event_date_id' = p_event_date_id::text)
     AND (q.metadata->>'kind' = 'event_changed'
          OR (p_kind = 'event_cancelled' AND q.metadata->>'kind' LIKE 'event_reminder%'));

  FOR r IN
    SELECT t.user_id, count(*) AS n, min(t.id::text) AS one_ticket
      FROM tickets t
     WHERE t.event_id = p_event_id
       AND (p_event_date_id IS NULL OR t.event_date_id = p_event_date_id)
       AND t.status IN ('VALID', 'ACTIVE') AND t.user_id IS NOT NULL
     GROUP BY t.user_id
  LOOP
    v_id := notif_enqueue(r.user_id, p_kind, p_title, p_message, '/profile/my-tickets', 'Voir mes billets',
              jsonb_build_object('event_id', p_event_id, 'event_date_id', p_event_date_id, 'image_url', v_image,
                                 'cta_label', 'Voir mes billets', 'email_subject', p_email_subject, 'change', p_signature)
              || CASE WHEN r.n = 1 THEN jsonb_build_object('ticket_id', r.one_ticket) ELSE '{}'::jsonb END,
              ARRAY['in_app', 'push', 'email'],
              'eventupd:' || v_scope || ':' || p_signature || ':' || r.user_id, 'high', v_sched, p_expires_at);
    IF v_id IS NOT NULL THEN v_members := v_members + 1; END IF;
  END LOOP;

  FOR r IN
    SELECT DISTINCT lower(trim(o.guest_email)) AS email
      FROM orders o JOIN tickets t ON t.order_id = o.id
     WHERE o.user_id IS NULL AND o.status = 'COMPLETED'
       AND nullif(trim(o.guest_email), '') IS NOT NULL AND lower(trim(o.guest_email)) NOT LIKE '%@temba.temp'
       AND t.event_id = p_event_id
       AND (p_event_date_id IS NULL OR t.event_date_id = p_event_date_id)
       AND t.status IN ('VALID', 'ACTIVE') AND t.user_id IS NULL
       -- Same address as a member already alerted above → one message only.
       AND NOT EXISTS (SELECT 1 FROM auth.users u JOIN tickets t2 ON t2.user_id = u.id AND t2.event_id = p_event_id
                                AND t2.status IN ('VALID', 'ACTIVE')
                                AND (p_event_date_id IS NULL OR t2.event_date_id = p_event_date_id)
                        WHERE lower(u.email) = lower(trim(o.guest_email)))
  LOOP
    v_id := notif_enqueue_guest_email(r.email, p_kind, p_title, p_guest_message, '/find-tickets',
              jsonb_build_object('event_id', p_event_id, 'event_date_id', p_event_date_id, 'image_url', v_image,
                                 'cta_label', 'Retrouver mes billets', 'email_subject', p_email_subject,
                                 'change', p_signature, 'priority', 'high'),
              'guesteventupd:' || v_scope || ':' || p_signature || ':' || md5(r.email), v_sched, p_expires_at);
    IF v_id IS NOT NULL THEN v_guests := v_guests + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('members', v_members, 'guests', v_guests);
END $function$;
REVOKE ALL ON FUNCTION public.notif_enqueue_event_update(uuid, uuid, text, text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notif_on_event_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tz text := coalesce(nullif(NEW.timezone, ''), 'Africa/Ouagadougou');
  v_today date := (now() AT TIME ZONE coalesce(nullif(NEW.timezone, ''), 'Africa/Ouagadougou'))::date;
  v_old_place text; v_new_place text; v_cancel boolean; v_date_chg boolean; v_time_chg boolean; v_place_chg boolean;
  v_title text := coalesce(nullif(trim(NEW.title), ''), 'votre événement');
  v_msg text; v_when text; v_sig text; v_qr text := ' Vos billets restent valables.';
BEGIN
  BEGIN
    IF NEW.deleted_at IS NOT NULL OR coalesce(NEW.is_permanent, false) THEN RETURN NULL; END IF;
    v_cancel := upper(coalesce(NEW.status, '')) IN ('CANCELLED', 'CANCELED')
                AND upper(coalesce(OLD.status, '')) = 'PUBLISHED';
    IF NOT v_cancel AND (upper(coalesce(NEW.status, '')) <> 'PUBLISHED' OR upper(coalesce(OLD.status, '')) <> 'PUBLISHED') THEN
      RETURN NULL;
    END IF;
    -- Never alert about an event that was already over.
    IF coalesce(OLD.date, NEW.date) IS NULL OR greatest(OLD.date, NEW.date) < v_today THEN RETURN NULL; END IF;

    IF v_cancel THEN
      IF coalesce(notif_setting('event_cancel_alerts_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN RETURN NULL; END IF;
      v_msg := 'L''événement prévu le ' || notif_fr_date(OLD.date) || ' est annulé. Nous vous contacterons au sujet de vos billets.';
      PERFORM notif_enqueue_event_update(NEW.id, NULL, 'event_cancelled', 'Annulation : ' || v_title, v_msg, v_msg,
                'Annulation : ' || v_title, 'cancelled', now() + interval '7 days');
      RETURN NULL;
    END IF;

    IF coalesce(notif_setting('event_change_alerts_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN RETURN NULL; END IF;
    SELECT coalesce((SELECT name FROM venues WHERE id = OLD.venue_id), nullif(trim(OLD.venue), ''), OLD.location) INTO v_old_place;
    SELECT coalesce((SELECT name FROM venues WHERE id = NEW.venue_id), nullif(trim(NEW.venue), ''), NEW.location) INTO v_new_place;
    v_date_chg := OLD.date IS DISTINCT FROM NEW.date;
    v_time_chg := notif_fr_time(OLD.time) IS DISTINCT FROM notif_fr_time(NEW.time);
    v_place_chg := lower(trim(coalesce(v_old_place, ''))) <> lower(trim(coalesce(v_new_place, '')))
                   AND nullif(trim(v_new_place), '') IS NOT NULL;
    IF NOT (v_date_chg OR v_time_chg OR v_place_chg) THEN RETURN NULL; END IF;

    v_when := notif_fr_date(NEW.date) || coalesce(' à ' || nullif(notif_fr_time(NEW.time), ''), '');
    v_msg := CASE
               WHEN v_date_chg THEN 'Nouvelle date : ' || v_when || '.'
               WHEN v_time_chg THEN 'Nouvel horaire : ' || v_when || '.'
               ELSE '' END
             || CASE WHEN v_place_chg THEN CASE WHEN v_date_chg OR v_time_chg THEN ' ' ELSE '' END || 'Nouveau lieu : ' || trim(v_new_place) || '.' ELSE '' END
             || v_qr;
    v_sig := md5(coalesce(NEW.date::text, '') || '|' || coalesce(notif_fr_time(NEW.time), '') || '|' || lower(trim(coalesce(v_new_place, ''))));
    PERFORM notif_enqueue_event_update(NEW.id, NULL, 'event_changed', 'Changement pour ' || v_title, v_msg, v_msg,
              'Changement pour ' || v_title, v_sig,
              greatest(now() + interval '1 day', ((NEW.date + interval '1 day')::timestamp AT TIME ZONE v_tz)));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notif_on_event_change skipped %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.notif_on_event_date_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  e record; v_today date; v_msg text; v_when text; v_cancel boolean; v_sig text; v_title text;
BEGIN
  BEGIN
    SELECT id, title, status, deleted_at, coalesce(nullif(timezone, ''), 'Africa/Ouagadougou') AS tz
      INTO e FROM events WHERE id = NEW.event_id;
    IF NOT FOUND OR e.deleted_at IS NOT NULL OR upper(coalesce(e.status, '')) <> 'PUBLISHED' THEN RETURN NULL; END IF;
    v_today := (now() AT TIME ZONE e.tz)::date;
    IF greatest(OLD.date, NEW.date) < v_today THEN RETURN NULL; END IF;
    v_title := coalesce(nullif(trim(e.title), ''), 'votre événement');
    v_cancel := upper(coalesce(NEW.status, '')) IN ('CANCELLED', 'CANCELED')
                AND upper(coalesce(OLD.status, '')) NOT IN ('CANCELLED', 'CANCELED');

    IF v_cancel THEN
      IF coalesce(notif_setting('event_cancel_alerts_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN RETURN NULL; END IF;
      v_msg := 'La date du ' || notif_fr_date(OLD.date) || ' est annulée. Nous vous contacterons au sujet de vos billets.';
      PERFORM notif_enqueue_event_update(e.id, NEW.id, 'event_cancelled', 'Annulation : ' || v_title, v_msg, v_msg,
                'Annulation : ' || v_title || ', ' || notif_fr_date(OLD.date), 'cancelled', now() + interval '7 days');
      RETURN NULL;
    END IF;

    IF upper(coalesce(NEW.status, '')) IN ('CANCELLED', 'CANCELED') THEN RETURN NULL; END IF;
    IF coalesce(notif_setting('event_change_alerts_enabled'), 'false'::jsonb) <> 'true'::jsonb THEN RETURN NULL; END IF;
    IF OLD.date IS NOT DISTINCT FROM NEW.date AND notif_fr_time(OLD.start_time) IS NOT DISTINCT FROM notif_fr_time(NEW.start_time) THEN
      RETURN NULL;
    END IF;
    v_when := notif_fr_date(NEW.date) || coalesce(' à ' || nullif(notif_fr_time(NEW.start_time), ''), '');
    v_msg := CASE WHEN OLD.date IS DISTINCT FROM NEW.date
                  THEN 'La date du ' || notif_fr_date(OLD.date) || ' change. Nouvelle date : ' || v_when || '.'
                  ELSE 'Nouvel horaire : ' || v_when || '.' END
             || ' Vos billets restent valables.';
    v_sig := md5(coalesce(NEW.date::text, '') || '|' || coalesce(notif_fr_time(NEW.start_time), ''));
    PERFORM notif_enqueue_event_update(e.id, NEW.id, 'event_changed', 'Changement pour ' || v_title, v_msg, v_msg,
              'Changement pour ' || v_title, v_sig,
              greatest(now() + interval '1 day', ((NEW.date + interval '1 day')::timestamp AT TIME ZONE e.tz)));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notif_on_event_date_change skipped %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $function$;

DROP TRIGGER IF EXISTS zz_notif_event_change ON public.events;
CREATE TRIGGER zz_notif_event_change
  AFTER UPDATE OF date, time, venue, venue_id, location, status ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.notif_on_event_change();

DROP TRIGGER IF EXISTS zz_notif_event_date_change ON public.event_dates;
CREATE TRIGGER zz_notif_event_date_change
  AFTER UPDATE OF date, start_time, status ON public.event_dates
  FOR EACH ROW EXECUTE FUNCTION public.notif_on_event_date_change();

COMMIT;
