-- WhatsApp in-chat ticket booking on +226 46942158 (whatsapp-webhook).
--
-- NOT applied to production. Apply only after Thierry approves.
--
-- One row per buyer WhatsApp number: the current step of the booking chat, what they picked,
-- the order / payment being paid, and the last Meta message ids already handled (Meta retries
-- the webhook, so a repeated message id must never send a second reply or start a second payment).
--
-- Service role only: RLS on, no policies, no grants to anon / authenticated.
-- Additive only: no existing table changes. Safe to re-run (IF NOT EXISTS).

BEGIN;

CREATE TABLE IF NOT EXISTS public.whatsapp_booking_sessions (
  phone                 text PRIMARY KEY,
  step                  text NOT NULL DEFAULT 'idle',
  event_id              uuid REFERENCES public.events(id) ON DELETE SET NULL,
  event_date_id         uuid REFERENCES public.event_dates(id) ON DELETE SET NULL,
  ticket_type_id        uuid REFERENCES public.ticket_types(id) ON DELETE SET NULL,
  quantity              integer,
  provider              text,
  payer_phone           text,
  unit_price            numeric,
  total_amount          numeric,
  order_id              uuid,
  payment_id            uuid,
  state                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_message_ids text[] NOT NULL DEFAULT '{}',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_booking_sessions_updated_at_idx
  ON public.whatsapp_booking_sessions (updated_at);

ALTER TABLE public.whatsapp_booking_sessions ENABLE ROW LEVEL SECURITY;
-- No policy on purpose: only the service role (whatsapp-webhook) reads and writes sessions.
REVOKE ALL ON public.whatsapp_booking_sessions FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.whatsapp_booking_sessions IS
  'WhatsApp in-chat booking state, one row per buyer number (digits, e.g. 22670123456). Service role only.';

COMMIT;
