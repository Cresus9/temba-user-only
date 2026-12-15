/*
  # checkout reminders — Bugbot fixes for PR #71

  NOT APPLIED. File only: Thierry must approve before this runs on production.
  Replaces public.checkout_reminder_candidates(...) (return type gains one column, so it is dropped and recreated).
  No table, column, cron job or setting is changed. The deployed edge function v1 keeps working with the new
  column present (it ignores it); the fixed edge function needs this migration applied first, because it reads
  push_allowed.

  Fixes:
    1. Stock check: ticket_types.available already subtracts live holds, including this order's own hold when a
       payment retry extended it. The order's own live hold is added back before comparing with the quantity.
    2. New column push_allowed (notification preference "push"), so the edge function never pushes to a user who
       turned push off.
    3. A log row stuck in status 'sending' for more than 10 minutes (the function stopped between claiming the
       order and recording the result) no longer blocks that order forever; it becomes a candidate again and the
       edge function re-claims it. Provider idempotency keys make a re-send of an email that did go out a no-op.
*/

DROP FUNCTION IF EXISTS public.checkout_reminder_candidates(integer, integer, integer);

CREATE FUNCTION public.checkout_reminder_candidates(p_min_minutes integer, p_max_minutes integer, p_limit integer DEFAULT 50)
RETURNS TABLE (
  order_id uuid, user_id uuid, event_id uuid, event_date_id uuid, created_at timestamptz, status text, total numeric,
  email text, event_title text, event_slug text, event_image text, event_day date, event_venue text, event_city text,
  has_push_token boolean, covered_by_app_pipeline boolean, push_allowed boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
WITH cfg AS (SELECT p_min_minutes AS min_m, p_max_minutes AS max_m),
base AS (
  SELECT o.id AS order_id, o.user_id, o.event_id, o.event_date_id, o.created_at, o.status, o.total,
         o.ticket_quantities,
         lower(btrim(COALESCE(
           NULLIF(o.guest_email, ''),
           (SELECT g.email FROM public.guest_orders g WHERE g.order_id = o.id ORDER BY g.created_at LIMIT 1),
           (SELECT p.email FROM public.profiles p WHERE p.user_id = o.user_id LIMIT 1)
         ))) AS raw_email
  FROM public.orders o, cfg
  WHERE o.total > 0
    AND NOT EXISTS (SELECT 1 FROM public.payments pc WHERE pc.order_id = o.id AND pc.status = 'completed')
    AND o.created_at <= now() - make_interval(mins => cfg.min_m)
    AND o.created_at >  now() - make_interval(mins => cfg.max_m)
    AND (o.status = 'AWAITING_PAYMENT'
         OR o.status = 'CANCELLED')
),
cand AS (
  SELECT b.*,
         CASE WHEN b.raw_email LIKE '%@%' AND b.raw_email NOT LIKE '%@temba.temp' THEN b.raw_email END AS email,
         e.title AS event_title, e.slug AS event_slug, e.image_url AS event_image,
         COALESCE(ed.date, e.date) AS event_day, COALESCE(NULLIF(e.timezone,''), 'Africa/Ouagadougou') AS event_tz,
         COALESCE(NULLIF(e.venue,''), e.location) AS event_venue, e.city AS event_city
  FROM base b
  JOIN public.events e ON e.id = b.event_id
  LEFT JOIN public.event_dates ed ON ed.id = b.event_date_id
  WHERE e.deleted_at IS NULL
    AND upper(COALESCE(e.status,'')) = 'PUBLISHED'
    AND (COALESCE(e.is_permanent,false) OR COALESCE(ed.date, e.date) IS NULL
         OR COALESCE(ed.date, e.date) >= (now() AT TIME ZONE COALESCE(NULLIF(e.timezone,''),'Africa/Ouagadougou'))::date)
    AND upper(COALESCE(ed.status,'ACTIVE')) NOT IN ('SOLD_OUT','CANCELLED','CANCELED')
    AND b.ticket_quantities IS NOT NULL AND jsonb_typeof(b.ticket_quantities) = 'object' AND b.ticket_quantities <> '{}'::jsonb
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each_text(b.ticket_quantities) kv
      LEFT JOIN public.ticket_types tt ON tt.id::text = kv.key
      WHERE tt.id IS NULL OR NOT COALESCE(tt.sales_enabled,false) OR (COALESCE(tt.available,0)
           + COALESCE((SELECT SUM(h.quantity) FROM public.order_ticket_holds h
                        WHERE h.order_id = b.order_id AND h.ticket_type_id = tt.id
                          AND h.status = 'active' AND h.expires_at > now()), 0)) < GREATEST(kv.value::int,1))
)
SELECT c.order_id, c.user_id, c.event_id, c.event_date_id, c.created_at, c.status, c.total, c.email,
       c.event_title, c.event_slug, c.event_image, c.event_day, c.event_venue, c.event_city,
       EXISTS (SELECT 1 FROM public.push_tokens pt WHERE pt.user_id = c.user_id AND COALESCE(pt.is_active,true)) AS has_push_token,
       EXISTS (SELECT 1 FROM public.abandoned_checkouts ac WHERE ac.user_id = c.user_id AND ac.event_id = c.event_id
                 AND ac.created_at >= c.created_at - interval '2 hours' AND ac.created_at <= c.created_at + interval '2 hours') AS covered_by_app_pipeline,
       (c.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.notif_effective_prefs(c.user_id) pp WHERE pp.push)) AS push_allowed
FROM cand c
WHERE (c.email IS NOT NULL OR c.user_id IS NOT NULL)
  -- buyer has not (since) completed an order for this event
  AND NOT EXISTS (SELECT 1 FROM public.orders o2 WHERE o2.event_id = c.event_id AND o2.status = 'COMPLETED' AND o2.created_at >= c.created_at - interval '1 day'
                    AND ((c.user_id IS NOT NULL AND o2.user_id = c.user_id)
                      OR (c.email IS NOT NULL AND lower(o2.guest_email) = c.email)
                      OR (c.email IS NOT NULL AND EXISTS (SELECT 1 FROM public.guest_orders g2 WHERE g2.order_id = o2.id AND lower(g2.email) = c.email))))
  -- not already reminded for this order; max 1 per buyer per 24h
  AND NOT EXISTS (SELECT 1 FROM public.checkout_reminder_log l WHERE l.order_id = c.order_id
                    AND NOT (l.status = 'sending' AND l.sent_at < now() - interval '10 minutes'))
  AND NOT EXISTS (SELECT 1 FROM public.checkout_reminder_log l WHERE l.status <> 'failed' AND l.sent_at > now() - interval '24 hours'
                    AND l.order_id <> c.order_id
                    AND ((c.user_id IS NOT NULL AND l.user_id = c.user_id) OR (c.email IS NOT NULL AND l.email = c.email)))
  -- opt-outs: our own list, newsletter unsubscribes, account notification preferences
  AND NOT (c.email IS NOT NULL AND EXISTS (SELECT 1 FROM public.checkout_reminder_optouts x WHERE x.email = c.email))
  AND NOT (c.email IS NOT NULL AND EXISTS (SELECT 1 FROM public.newsletter_subscribers n WHERE lower(n.email) = c.email AND (n.unsubscribed_at IS NOT NULL OR upper(n.status) <> 'ACTIVE')))
  AND (c.user_id IS NULL OR EXISTS (SELECT 1 FROM public.notif_effective_prefs(c.user_id) p WHERE p.email AND p.order_updates))
ORDER BY c.created_at
LIMIT LEAST(GREATEST(p_limit,1),200)
$fn$;

REVOKE ALL ON FUNCTION public.checkout_reminder_candidates(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_reminder_candidates(integer, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.checkout_reminder_candidates(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_reminder_candidates(integer, integer, integer) TO service_role;

/* ROLLBACK (also unapplied): re-run section 4 of 20261215120000_checkout_reminders.sql after
   DROP FUNCTION IF EXISTS public.checkout_reminder_candidates(integer, integer, integer); */
