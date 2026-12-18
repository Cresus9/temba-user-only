-- Rollback of 20261218120000_whatsapp_otp_messages.sql. Drops OTP log rows.
BEGIN;

DELETE FROM public.whatsapp_messages WHERE kind = 'otp';

ALTER TABLE public.whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_kind_shape_check;
ALTER TABLE public.whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_kind_check;

ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_kind_check
  CHECK (kind IN ('ticket', 'promo'));

ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_kind_shape_check CHECK (
    (kind = 'ticket' AND order_id IS NOT NULL)
    OR (kind = 'promo' AND campaign IS NOT NULL)
  );

ALTER TABLE public.whatsapp_messages DROP COLUMN IF EXISTS sms_fallback_at;

COMMIT;
