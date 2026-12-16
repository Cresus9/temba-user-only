-- Rollback of 20261216123000_whatsapp_marketing_fixes.sql: back to the definitions of 20261216120000.
BEGIN;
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

DROP FUNCTION IF EXISTS public.whatsapp_e164(text);
COMMIT;
