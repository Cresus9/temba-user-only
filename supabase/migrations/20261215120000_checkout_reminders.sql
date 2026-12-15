/*
  # checkout reminders — abandoned-checkout reminder (email, optional push)

  NOT APPLIED. File only: Thierry must approve before this runs on production.
  Nothing here sends anything by itself. The edge function send-checkout-reminders does the sending,
  and it stays a no-op until the settings below are flipped.

  Adds:
    1. checkout_reminder_log       one row per reminded order (unique order_id = max 1 per order);
                                   email/user_id columns let the SQL enforce max 1 per buyer per 24h
    2. checkout_reminder_optouts   addresses that clicked "Ne plus recevoir ces rappels"
    3. notification_settings rows  (existing table): kill switch + dry run, defaults OFF / dry-run ON
    4. checkout_reminder_candidates(p_min_minutes, p_max_minutes, p_limit)   service role only
    5. pg_cron job send-checkout-reminders-every-15-min (calls the edge function with the existing
       vault secret 'notification_worker_secret', same pattern as notification-worker-every-minute)

  Existing, untouched: abandoned_checkouts + notif_enqueue_abandoned_checkouts*() already push logged-in
  app users (45 min, then 22 h). Their checkouts are returned with covered_by_app_pipeline = true and the
  function skips them, so nobody gets two reminders. This feature covers the gap: web/guest checkouts
  (guest_email / guest_orders.email) and logged-in users the push pipeline never recorded.

  No new columns on existing tables.
*/

-- 1. log -------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.checkout_reminder_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id     uuid,
  email       text,
  event_id    uuid,
  channel     text NOT NULL CHECK (channel IN ('email','push','whatsapp')),
  status      text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent','failed')),
  provider_id text,
  error       text,
  sent_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkout_reminder_log_user_sent_idx  ON public.checkout_reminder_log (user_id, sent_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS checkout_reminder_log_email_sent_idx ON public.checkout_reminder_log (email, sent_at DESC)   WHERE email IS NOT NULL;
ALTER TABLE public.checkout_reminder_log ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
REVOKE ALL ON public.checkout_reminder_log FROM anon, authenticated;

-- 2. opt-outs --------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.checkout_reminder_optouts (
  email      text PRIMARY KEY CHECK (email = lower(email)),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.checkout_reminder_optouts ENABLE ROW LEVEL SECURITY;  -- no policies: service role only
REVOKE ALL ON public.checkout_reminder_optouts FROM anon, authenticated;

-- 3. kill switch + dry run (existing config table) -------------------------------------------------
INSERT INTO public.notification_settings (key, value) VALUES
  ('checkout_reminder_email_enabled', 'false'::jsonb),
  ('checkout_reminder_push_enabled',  'false'::jsonb),
  ('checkout_reminder_dry_run',       'true'::jsonb),
  ('checkout_reminder_min_minutes',   '30'::jsonb),
  ('checkout_reminder_max_minutes',   '90'::jsonb),
  ('checkout_reminder_max_per_run',   '50'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- 4. candidates ------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checkout_reminder_candidates(p_min_minutes integer, p_max_minutes integer, p_limit integer DEFAULT 50)
RETURNS TABLE (
  order_id uuid, user_id uuid, event_id uuid, event_date_id uuid, created_at timestamptz, status text, total numeric,
  email text, event_title text, event_slug text, event_image text, event_day date, event_venue text, event_city text,
  has_push_token boolean, covered_by_app_pipeline boolean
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
      WHERE tt.id IS NULL OR NOT COALESCE(tt.sales_enabled,false) OR COALESCE(tt.available,0) < GREATEST(kv.value::int,1))
)
SELECT c.order_id, c.user_id, c.event_id, c.event_date_id, c.created_at, c.status, c.total, c.email,
       c.event_title, c.event_slug, c.event_image, c.event_day, c.event_venue, c.event_city,
       EXISTS (SELECT 1 FROM public.push_tokens pt WHERE pt.user_id = c.user_id AND COALESCE(pt.is_active,true)) AS has_push_token,
       EXISTS (SELECT 1 FROM public.abandoned_checkouts ac WHERE ac.user_id = c.user_id AND ac.event_id = c.event_id
                 AND ac.created_at >= c.created_at - interval '2 hours' AND ac.created_at <= c.created_at + interval '2 hours') AS covered_by_app_pipeline
FROM cand c
WHERE (c.email IS NOT NULL OR c.user_id IS NOT NULL)
  -- buyer has not (since) completed an order for this event
  AND NOT EXISTS (SELECT 1 FROM public.orders o2 WHERE o2.event_id = c.event_id AND o2.status = 'COMPLETED' AND o2.created_at >= c.created_at - interval '1 day'
                    AND ((c.user_id IS NOT NULL AND o2.user_id = c.user_id)
                      OR (c.email IS NOT NULL AND lower(o2.guest_email) = c.email)
                      OR (c.email IS NOT NULL AND EXISTS (SELECT 1 FROM public.guest_orders g2 WHERE g2.order_id = o2.id AND lower(g2.email) = c.email))))
  -- not already reminded for this order; max 1 per buyer per 24h
  AND NOT EXISTS (SELECT 1 FROM public.checkout_reminder_log l WHERE l.order_id = c.order_id)
  AND NOT EXISTS (SELECT 1 FROM public.checkout_reminder_log l WHERE l.status <> 'failed' AND l.sent_at > now() - interval '24 hours'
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

-- 5. schedule (no-op until the settings above are switched on) -------------------------------------
SELECT cron.schedule(
  'send-checkout-reminders-every-15-min',
  '*/15 * * * *',
  $cron$
  SELECT net.http_post(
    url := 'https://wlyncuwbzhzjafmqozcm.supabase.co/functions/v1/send-checkout-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-worker-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'notification_worker_secret' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
  $cron$
);

/* ROLLBACK (also unapplied):
   SELECT cron.unschedule('send-checkout-reminders-every-15-min');
   DROP FUNCTION IF EXISTS public.checkout_reminder_candidates(integer, integer, integer);
   DELETE FROM public.notification_settings WHERE key LIKE 'checkout_reminder_%';
   DROP TABLE IF EXISTS public.checkout_reminder_optouts, public.checkout_reminder_log;
*/
