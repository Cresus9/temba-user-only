-- WhatsApp MARKETING messages (template temba_promo_evenement_v2).
-- Applied to production on 2026-12-16 (Thierry approved).
--
-- Additive. The ticket messages (temba_billets_v1) keep working unchanged.
--   1. public.whatsapp_marketing_contacts: one row per phone (E.164) that ticked
--      « Recevoir les nouveaux événements Temba sur WhatsApp ». Separate from orders.whatsapp_opt_in:
--      accepting ticket messages is NOT marketing consent.
--      opted_out_at is set by the whatsapp-webhook (STOP / ARRET / désabonner, or Meta error 131050).
--      RLS on, no policy, no grant: only the service role reads it. Writes from the checkout go
--      through set_whatsapp_marketing_opt_in (SECURITY DEFINER), which checks the order like
--      set_order_whatsapp_opt_in does.
--   2. public.whatsapp_messages gets kind ('ticket' | 'promo'), campaign, event_id, contact_id.
--      order_id becomes nullable (promo rows have no order); ticket rows still need one (CHECK).
--      One promo per phone per campaign (partial unique index) = never the same event twice.
--
-- Rollback: supabase/rollback/20261216120000_whatsapp_marketing.down.sql

BEGIN;

CREATE TABLE IF NOT EXISTS public.whatsapp_marketing_contacts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone           text NOT NULL UNIQUE CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  country         text CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  user_id         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  order_id        uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  source          text NOT NULL DEFAULT 'checkout',
  opted_in_at     timestamptz NOT NULL DEFAULT now(),
  opted_out_at    timestamptz,
  opt_out_reason  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_marketing_contacts_audience_idx
  ON public.whatsapp_marketing_contacts (country, opted_in_at) WHERE opted_out_at IS NULL;

ALTER TABLE public.whatsapp_marketing_contacts ENABLE ROW LEVEL SECURITY;
-- No policy on purpose: only the service role (which bypasses RLS) reads or writes this table.
REVOKE ALL ON public.whatsapp_marketing_contacts FROM PUBLIC, anon, authenticated;

-- Calling-code prefix -> ISO country (the countries Temba sells in, plus the usual diaspora ones).
CREATE OR REPLACE FUNCTION public.whatsapp_phone_country(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_phone LIKE '+226%' THEN 'BF'
    WHEN p_phone LIKE '+225%' THEN 'CI'
    WHEN p_phone LIKE '+221%' THEN 'SN'
    WHEN p_phone LIKE '+223%' THEN 'ML'
    WHEN p_phone LIKE '+227%' THEN 'NE'
    WHEN p_phone LIKE '+228%' THEN 'TG'
    WHEN p_phone LIKE '+229%' THEN 'BJ'
    WHEN p_phone LIKE '+233%' THEN 'GH'
    WHEN p_phone LIKE '+224%' THEN 'GN'
    WHEN p_phone LIKE '+237%' THEN 'CM'
    WHEN p_phone LIKE '+33%'  THEN 'FR'
    WHEN p_phone LIKE '+32%'  THEN 'BE'
    WHEN p_phone LIKE '+1%'   THEN 'US'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION public.set_whatsapp_marketing_opt_in(
  p_order_id    uuid,
  p_phone       text,
  p_guest_token uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner   uuid;
  v_allowed boolean := false;
  v_digits  text;
  v_phone   text;
BEGIN
  IF p_order_id IS NULL OR p_phone IS NULL THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  -- Same rule as set_order_whatsapp_opt_in: the order's owner, or a guest holding its token.
  SELECT user_id INTO v_owner FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false);
  END IF;
  IF v_owner IS NOT NULL AND auth.uid() IS NOT NULL AND v_owner = auth.uid() THEN
    v_allowed := true;
  ELSIF p_guest_token IS NOT NULL THEN
    SELECT true INTO v_allowed FROM public.guest_orders g
     WHERE g.order_id = p_order_id AND g.token = p_guest_token LIMIT 1;
    v_allowed := COALESCE(v_allowed, false);
  END IF;
  IF NOT v_allowed THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  -- The checkout sends an international number (+226...). 8 bare digits = Burkina.
  v_digits := regexp_replace(p_phone, '[^0-9]', '', 'g');
  IF left(btrim(p_phone), 1) = '+' THEN
    v_phone := '+' || v_digits;
  ELSIF length(v_digits) = 8 THEN
    v_phone := '+226' || v_digits;
  ELSE
    v_phone := '+' || v_digits;
  END IF;
  IF v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  -- Ticking the box again is fresh consent, also after a STOP.
  INSERT INTO public.whatsapp_marketing_contacts AS c (phone, country, user_id, order_id, source, opted_in_at)
  VALUES (v_phone, public.whatsapp_phone_country(v_phone), v_owner, p_order_id, 'checkout', now())
  ON CONFLICT (phone) DO UPDATE
     SET opted_in_at    = now(),
         opted_out_at   = NULL,
         opt_out_reason = NULL,
         order_id       = EXCLUDED.order_id,
         user_id        = COALESCE(EXCLUDED.user_id, c.user_id),
         country        = COALESCE(EXCLUDED.country, c.country),
         source         = 'checkout',
         updated_at     = now();

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.set_whatsapp_marketing_opt_in(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_whatsapp_marketing_opt_in(uuid, text, uuid) TO anon, authenticated, service_role;

ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS kind       text NOT NULL DEFAULT 'ticket',
  ADD COLUMN IF NOT EXISTS campaign   text,
  ADD COLUMN IF NOT EXISTS event_id   uuid REFERENCES public.events(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contact_id uuid REFERENCES public.whatsapp_marketing_contacts(id) ON DELETE SET NULL;

ALTER TABLE public.whatsapp_messages ALTER COLUMN order_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_messages_kind_check') THEN
    ALTER TABLE public.whatsapp_messages
      ADD CONSTRAINT whatsapp_messages_kind_check CHECK (kind IN ('ticket', 'promo'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_messages_kind_shape_check') THEN
    ALTER TABLE public.whatsapp_messages
      ADD CONSTRAINT whatsapp_messages_kind_shape_check CHECK (
        (kind = 'ticket' AND order_id IS NOT NULL) OR (kind = 'promo' AND campaign IS NOT NULL)
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_promo_once
  ON public.whatsapp_messages (campaign, phone) WHERE kind = 'promo';
CREATE INDEX IF NOT EXISTS whatsapp_messages_phone_idx ON public.whatsapp_messages (phone);

COMMIT;
