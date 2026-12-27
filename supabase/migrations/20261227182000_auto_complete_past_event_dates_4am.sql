-- Auto-close Temba event days and past events (NOT APPLIED; needs Thierry's explicit approval).
--
-- Rule 1: every event day (event_dates row) becomes inactive at 04:00 local time the next
--         morning, in the event's timezone (default Africa/Ouagadougou). Its date-scoped
--         ticket tiers (ticket_types.event_date_id = that day) stop selling. Global tiers
--         (event_date_id IS NULL) and later days are not touched.
-- Rule 2: the whole event moves to past at 10:00 local time the day after its final day.
--         Final day = MAX(event_dates.date) over non-cancelled rows, else events.date.
--         events.status goes PUBLISHED -> COMPLETED (allowed by events_status_check).
--         Permanent attractions (is_permanent) are never moved.
--
-- Runs every 15 minutes through pg_cron. The migration does not run the function itself.

CREATE OR REPLACE FUNCTION public.complete_past_event_dates()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_dates integer := 0;
  v_tiers integer := 0;
  v_events integer := 0;
BEGIN
  -- Rule 1: close event days past 04:00 local the next morning.
  WITH due AS (
    SELECT ed.id
    FROM public.event_dates ed
    JOIN public.events e ON e.id = ed.event_id
    WHERE lower(ed.status) = 'active'
      AND ((ed.date + interval '1 day' + time '04:00:00')
            AT TIME ZONE COALESCE(NULLIF(trim(e.timezone), ''), 'Africa/Ouagadougou')) <= now()
  ),
  closed AS (
    UPDATE public.event_dates ed
    SET status = 'COMPLETED',
        updated_at = now()
    WHERE ed.id IN (SELECT id FROM due)
    RETURNING ed.id
  ),
  tiers AS (
    UPDATE public.ticket_types tt
    SET sales_enabled = false,
        updated_at = now()
    WHERE tt.event_date_id IN (SELECT id FROM closed)
      AND tt.sales_enabled = true
    RETURNING tt.id
  )
  SELECT (SELECT count(*) FROM closed), (SELECT count(*) FROM tiers)
    INTO v_dates, v_tiers;

  -- Rule 2: move published events to past (COMPLETED) at 10:00 local the day after the final day.
  WITH final_days AS (
    SELECT e.id,
           COALESCE(
             (SELECT max(ed.date)
                FROM public.event_dates ed
               WHERE ed.event_id = e.id
                 AND upper(COALESCE(ed.status, 'ACTIVE')) NOT IN ('CANCELLED', 'CANCELED')),
             e.date
           ) AS final_day,
           COALESCE(NULLIF(trim(e.timezone), ''), 'Africa/Ouagadougou') AS tz
    FROM public.events e
    WHERE e.status = 'PUBLISHED'
      AND COALESCE(e.is_permanent, false) = false
      AND e.deleted_at IS NULL
  ),
  moved AS (
    UPDATE public.events e
    SET status = 'COMPLETED',
        updated_at = now()
    FROM final_days f
    WHERE e.id = f.id
      AND e.status = 'PUBLISHED'
      AND f.final_day IS NOT NULL
      AND ((f.final_day + interval '1 day' + time '10:00:00') AT TIME ZONE f.tz) <= now()
    RETURNING e.id
  )
  SELECT count(*) INTO v_events FROM moved;

  RETURN jsonb_build_object(
    'event_dates_completed', v_dates,
    'ticket_types_disabled', v_tiers,
    'events_moved_to_past', v_events
  );
END;
$function$

REVOKE ALL ON FUNCTION public.complete_past_event_dates() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.complete_past_event_dates() FROM anon;
REVOKE ALL ON FUNCTION public.complete_past_event_dates() FROM authenticated;

-- Past events (COMPLETED) stay readable publicly so they still appear under "Passés",
-- on organizer profiles and on their event page (sales closed). Buyers keep their tickets.
DROP POLICY IF EXISTS "Public can view completed past events" ON public.events;
CREATE POLICY "Public can view completed past events"
  ON public.events FOR SELECT
  TO public
  USING (status = 'COMPLETED' AND deleted_at IS NULL);

-- Closed days stay readable so the public site can still know a multi-day event's final day
-- between 04:00 (days closed) and 10:00 (event moved to past).
DROP POLICY IF EXISTS "Anyone can view completed event dates" ON public.event_dates;
CREATE POLICY "Anyone can view completed event dates"
  ON public.event_dates FOR SELECT
  TO public
  USING (status = 'COMPLETED');

-- Idempotent schedule: every 15 minutes.
DO $cron$
DECLARE
  v_jobid bigint;
BEGIN
  FOR v_jobid IN SELECT jobid FROM cron.job WHERE jobname = 'auto-complete-past-event-dates' LOOP
    PERFORM cron.unschedule(v_jobid);
  END LOOP;
  PERFORM cron.schedule('auto-complete-past-event-dates', '*/15 * * * *', 'SELECT public.complete_past_event_dates();');
END;
$cron$;
