/*
  # claim_free_ticket — public free-ticket claim (guest, no account)

  NOT APPLIED. File only: Thierry must approve before this runs on production.

  Used by the edge function claim-free-ticket (service role only). One call, one transaction:
    1. locks the ticket_types row (serializes claims, so the cap can never be exceeded)
    2. refuses when free_allocation is 0/NULL (page closed) or all free tickets are used
    3. refuses a second claim for the same phone (last 8 digits) or e-mail on the same event,
       including guest orders, accounts with that phone/e-mail, and pending free reservations
    4. creates the same rows the admin free-ticket flow creates:
         orders        (user_id NULL, guest_email = real e-mail or '<digits>@temba.temp',
                        total 0, COMPLETED, payment_method FREE_TICKET)
         tickets       (is_free_ticket true, VALID, qr_code default 'Temba:<uuid>')
         guest_orders  (token, email, phone, name) so /guest/tickets/:token,
                        /find-tickets and claim-guest-orders (account link by phone/e-mail) work
       Existing triggers then update ticket_types.free_used and .available.
  No new columns, no new tables.
*/

CREATE OR REPLACE FUNCTION public.claim_free_ticket(
  p_event_id       uuid,
  p_ticket_type_id uuid,
  p_name           text,
  p_phone          text,
  p_email          text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_tt           record;
  v_used         integer;
  v_email        text;
  v_phone_digits text;
  v_phone8       text;
  v_guest_email  text;
  v_name         text;
  v_order_id     uuid;
  v_ticket_id    uuid;
  v_qr           text;
  v_token        uuid;
BEGIN
  v_email        := NULLIF(lower(btrim(COALESCE(p_email, ''))), '');
  v_phone_digits := NULLIF(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g'), '');
  v_phone8       := CASE WHEN length(COALESCE(v_phone_digits, '')) >= 8 THEN right(v_phone_digits, 8) END;
  v_name         := COALESCE(NULLIF(btrim(COALESCE(p_name, '')), ''), 'Invité');

  IF v_email IS NULL AND v_phone8 IS NULL THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  SELECT * INTO v_tt
  FROM ticket_types
  WHERE id = p_ticket_type_id AND event_id = p_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'closed');
  END IF;

  IF COALESCE(v_tt.free_allocation, 0) <= 0 THEN
    RETURN jsonb_build_object('status', 'closed');
  END IF;

  -- Used = free tickets already issued + reservations the organizer made that are not a ticket yet
  -- (they become a ticket when the person signs up, so they hold a slot in the quota).
  SELECT COUNT(*) INTO v_used
  FROM tickets
  WHERE ticket_type_id = p_ticket_type_id AND is_free_ticket = true;

  SELECT v_used + COUNT(*) INTO v_used
  FROM pending_free_ticket_reservations
  WHERE ticket_type_id = p_ticket_type_id AND status = 'PENDING';

  IF v_used >= v_tt.free_allocation OR COALESCE(v_tt.available, 0) <= 0 THEN
    RETURN jsonb_build_object('status', 'exhausted', 'remaining', 0);
  END IF;

  -- One claim per phone / e-mail and event: guest orders
  IF EXISTS (
    SELECT 1
    FROM orders o
    JOIN guest_orders g ON g.order_id = o.id
    WHERE o.event_id = p_event_id
      AND o.payment_method = 'FREE_TICKET'
      AND o.status = 'COMPLETED'
      AND (
        (v_email IS NOT NULL AND lower(g.email) = v_email)
        OR (v_phone8 IS NOT NULL AND right(regexp_replace(COALESCE(g.phone, ''), '\D', '', 'g'), 8) = v_phone8)
      )
  ) THEN
    RETURN jsonb_build_object('status', 'already_claimed');
  END IF;

  -- ... accounts that already hold a free ticket for this event
  IF EXISTS (
    SELECT 1
    FROM orders o
    JOIN profiles p ON p.user_id = o.user_id
    WHERE o.event_id = p_event_id
      AND o.payment_method = 'FREE_TICKET'
      AND o.status = 'COMPLETED'
      AND (
        (v_email IS NOT NULL AND lower(p.email) = v_email)
        OR (v_phone8 IS NOT NULL AND right(regexp_replace(COALESCE(p.phone, ''), '\D', '', 'g'), 8) = v_phone8)
      )
  ) THEN
    RETURN jsonb_build_object('status', 'already_claimed');
  END IF;

  -- ... and people already reserved by the organizer (ticket is created when they sign up)
  IF EXISTS (
    SELECT 1
    FROM pending_free_ticket_reservations r
    WHERE r.event_id = p_event_id
      AND r.status = 'PENDING'
      AND (
        (v_email IS NOT NULL AND lower(r.recipient_email) = v_email)
        OR (v_phone8 IS NOT NULL AND right(regexp_replace(COALESCE(r.recipient_phone, ''), '\D', '', 'g'), 8) = v_phone8)
      )
  ) THEN
    RETURN jsonb_build_object('status', 'already_reserved');
  END IF;

  v_guest_email := COALESCE(v_email, v_phone_digits || '@temba.temp');

  INSERT INTO orders (user_id, guest_email, event_id, total, status, payment_method, invitation_code)
  VALUES (NULL, v_guest_email, p_event_id, 0, 'COMPLETED', 'FREE_TICKET', 'FREE_CLAIM_' || gen_random_uuid()::text)
  RETURNING id INTO v_order_id;

  INSERT INTO tickets (event_id, ticket_type_id, user_id, order_id, is_free_ticket, status)
  VALUES (p_event_id, p_ticket_type_id, NULL, v_order_id, true, 'VALID')
  RETURNING id, qr_code INTO v_ticket_id, v_qr;

  INSERT INTO guest_orders (order_id, email, name, phone)
  VALUES (v_order_id, v_guest_email, v_name, NULLIF(btrim(COALESCE(p_phone, '')), ''))
  RETURNING token INTO v_token;

  RETURN jsonb_build_object(
    'status',    'created',
    'order_id',  v_order_id,
    'ticket_id', v_ticket_id,
    'token',     v_token,
    'remaining', GREATEST(v_tt.free_allocation - v_used - 1, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_free_ticket(uuid, uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_free_ticket(uuid, uuid, text, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_free_ticket(uuid, uuid, text, text, text) TO service_role;
