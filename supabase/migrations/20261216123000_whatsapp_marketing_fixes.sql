-- Fixes on 20261216120000_whatsapp_marketing (review of PR #74). Applied to production on 2026-12-16.
--   1. set_whatsapp_marketing_opt_in only accepts a number already tied to the order
--      (orders.whatsapp_phone, guest_orders.phone, the owner's profiles.phone, or the payment phone),
--      so nobody can subscribe a third party's number.
--   2. whatsapp_phone_country covers every dial code of the checkout country picker (+1 = US),
--      and existing contacts with no country are backfilled.
-- Rollback: supabase/rollback/20261216123000_whatsapp_marketing_fixes.down.sql (restores the first version).

BEGIN;

-- Any typed number -> E.164 the way the checkout does it (8 digits or 0 + 8 digits = Burkina). NULL if unusable.
CREATE OR REPLACE FUNCTION public.whatsapp_e164(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  d text := regexp_replace(COALESCE(p_raw, ''), '[^0-9]', '', 'g');
  v text;
BEGIN
  IF d = '' THEN RETURN NULL; END IF;
  IF left(btrim(p_raw), 1) = '+' THEN
    v := '+' || d;
  ELSIF left(d, 2) = '00' THEN
    v := '+' || substr(d, 3);
  ELSIF length(d) = 8 THEN
    v := '+226' || d;
  ELSIF length(d) = 9 AND left(d, 1) = '0' THEN
    v := '+226' || substr(d, 2);
  ELSE
    v := '+' || d;
  END IF;
  RETURN CASE WHEN v ~ '^\+[1-9][0-9]{7,14}$' THEN v ELSE NULL END;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_phone_country(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_phone LIKE '+212%' THEN 'MA'
    WHEN p_phone LIKE '+213%' THEN 'DZ'
    WHEN p_phone LIKE '+216%' THEN 'TN'
    WHEN p_phone LIKE '+221%' THEN 'SN'
    WHEN p_phone LIKE '+223%' THEN 'ML'
    WHEN p_phone LIKE '+225%' THEN 'CI'
    WHEN p_phone LIKE '+226%' THEN 'BF'
    WHEN p_phone LIKE '+227%' THEN 'NE'
    WHEN p_phone LIKE '+228%' THEN 'TG'
    WHEN p_phone LIKE '+229%' THEN 'BJ'
    WHEN p_phone LIKE '+233%' THEN 'GH'
    WHEN p_phone LIKE '+234%' THEN 'NG'
    WHEN p_phone LIKE '+250%' THEN 'RW'
    WHEN p_phone LIKE '+251%' THEN 'ET'
    WHEN p_phone LIKE '+254%' THEN 'KE'
    WHEN p_phone LIKE '+255%' THEN 'TZ'
    WHEN p_phone LIKE '+256%' THEN 'UG'
    WHEN p_phone LIKE '+257%' THEN 'BI'
    WHEN p_phone LIKE '+260%' THEN 'ZM'
    WHEN p_phone LIKE '+263%' THEN 'ZW'
    WHEN p_phone LIKE '+27%' THEN 'ZA'
    WHEN p_phone LIKE '+33%' THEN 'FR'
    WHEN p_phone LIKE '+44%' THEN 'GB'
    WHEN p_phone LIKE '+49%' THEN 'DE'
    WHEN p_phone LIKE '+86%' THEN 'CN'
    WHEN p_phone LIKE '+91%' THEN 'IN'
    WHEN p_phone LIKE '+1%' THEN 'US'
    WHEN p_phone LIKE '+237%' THEN 'CM'
    WHEN p_phone LIKE '+224%' THEN 'GN'
    WHEN p_phone LIKE '+222%' THEN 'MR'
    WHEN p_phone LIKE '+241%' THEN 'GA'
    WHEN p_phone LIKE '+242%' THEN 'CG'
    WHEN p_phone LIKE '+243%' THEN 'CD'
    WHEN p_phone LIKE '+32%'  THEN 'BE'
    WHEN p_phone LIKE '+41%'  THEN 'CH'
    ELSE NULL
  END
$$;

UPDATE public.whatsapp_marketing_contacts
   SET country = public.whatsapp_phone_country(phone), updated_at = now()
 WHERE country IS NULL AND public.whatsapp_phone_country(phone) IS NOT NULL;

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
  v_owner    uuid;
  v_wa_phone text;
  v_allowed  boolean := false;
  v_phone    text;
  v_tied     boolean := false;
BEGIN
  IF p_order_id IS NULL OR p_phone IS NULL THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  SELECT user_id, whatsapp_phone INTO v_owner, v_wa_phone FROM public.orders WHERE id = p_order_id;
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

  v_phone := public.whatsapp_e164(p_phone);
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  -- The number must already belong to this order (typed at checkout for the tickets / the payment).
  v_tied := public.whatsapp_e164(v_wa_phone) = v_phone
    OR EXISTS (SELECT 1 FROM public.guest_orders g WHERE g.order_id = p_order_id AND public.whatsapp_e164(g.phone) = v_phone)
    OR (v_owner IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = v_owner AND public.whatsapp_e164(p.phone) = v_phone))
    OR EXISTS (SELECT 1 FROM public.payments pm WHERE pm.order_id = p_order_id AND public.whatsapp_e164(pm.metadata->>'phone') = v_phone);
  IF NOT COALESCE(v_tied, false) THEN
    RETURN jsonb_build_object('success', false, 'reason', 'phone_not_on_order');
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
REVOKE ALL ON FUNCTION public.whatsapp_e164(text) FROM PUBLIC, anon, authenticated;

COMMIT;
