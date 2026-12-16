-- WhatsApp ticket delivery (NB-59). Applied to production on 2026-12-16 (Thierry approved "apply").
--
-- What it adds (all additive, nothing existing is changed):
--   1. orders.whatsapp_opt_in  boolean NOT NULL DEFAULT false
--      orders.whatsapp_phone   text (the number the buyer chose for WhatsApp, as typed/normalized by the checkout)
--   2. public.whatsapp_messages: one row per order, written by finalize-order (service role) and
--      updated by the whatsapp-webhook function. RLS on, no policies, no grants for anon/authenticated.
--   3. public.set_order_whatsapp_opt_in(...): the only way the checkout records the opt-in.
--      Allowed for the order's owner (auth.uid() = orders.user_id) or for a guest holding the order's
--      guest token. Existing create-order RPCs are NOT touched.
--
-- Safe to apply before the Meta setup and before deploying finalize-order: without the Meta
-- secrets the sender does nothing.
--
-- Rollback: supabase/rollback/20261205150000_whatsapp_ticket_delivery.down.sql

BEGIN;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_phone  text;

CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_id    uuid,
  phone         text NOT NULL,
  template_name text,
  wa_message_id text UNIQUE,
  status        text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'accepted', 'sent', 'delivered', 'read', 'failed')),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  delivered_at  timestamptz,
  read_at       timestamptz,
  failed_at     timestamptz
);

CREATE INDEX IF NOT EXISTS whatsapp_messages_status_idx ON public.whatsapp_messages (status, created_at DESC);

ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
-- No policy on purpose: only the service role (which bypasses RLS) reads or writes this table.
REVOKE ALL ON public.whatsapp_messages FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_order_whatsapp_opt_in(
  p_order_id    uuid,
  p_opt_in      boolean,
  p_phone       text DEFAULT NULL,
  p_guest_token uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner   uuid;
  v_allowed boolean := false;
  v_phone   text;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  SELECT user_id INTO v_owner FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  IF v_owner IS NOT NULL AND auth.uid() IS NOT NULL AND v_owner = auth.uid() THEN
    v_allowed := true;
  ELSIF p_guest_token IS NOT NULL THEN
    SELECT true INTO v_allowed
    FROM public.guest_orders g
    WHERE g.order_id = p_order_id AND g.token = p_guest_token
    LIMIT 1;
    v_allowed := COALESCE(v_allowed, false);
  END IF;

  IF NOT v_allowed THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  -- Digits and a leading +, at most 20 characters. The sender normalizes to E.164 again.
  v_phone := NULLIF(left(regexp_replace(COALESCE(p_phone, ''), '[^0-9+]', '', 'g'), 20), '');

  UPDATE public.orders
     SET whatsapp_opt_in = COALESCE(p_opt_in, false),
         whatsapp_phone  = CASE WHEN COALESCE(p_opt_in, false) THEN v_phone ELSE NULL END
   WHERE id = p_order_id;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.set_order_whatsapp_opt_in(uuid, boolean, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_order_whatsapp_opt_in(uuid, boolean, text, uuid) TO anon, authenticated, service_role;

COMMIT;
