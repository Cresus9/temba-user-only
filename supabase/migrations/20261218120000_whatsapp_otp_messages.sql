-- WhatsApp OTP log + one Twilio SMS fallback per OTP message.
--
-- NOT applied to production by the deploy of this file. Apply only after review.
-- send-otp still delivers if this is missing (the log insert fails open). The async
-- fallback in whatsapp-webhook (Meta 131026 and other failed statuses) needs kind 'otp'
-- and sms_fallback_at.
--
-- whatsapp_messages.kind was ticket|promo, and the shape check required an order
-- (ticket) or a campaign (promo). An OTP has neither.

BEGIN;

ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS sms_fallback_at timestamptz;

ALTER TABLE public.whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_kind_check;
ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_kind_check
  CHECK (kind IN ('ticket', 'promo', 'otp'));

ALTER TABLE public.whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_kind_shape_check;
ALTER TABLE public.whatsapp_messages
  ADD CONSTRAINT whatsapp_messages_kind_shape_check CHECK (
    (kind = 'ticket' AND order_id IS NOT NULL)
    OR (kind = 'promo' AND campaign IS NOT NULL)
    OR (kind = 'otp')
  );

COMMENT ON COLUMN public.whatsapp_messages.sms_fallback_at IS
  'Set when a failed OTP WhatsApp send claimed the Twilio SMS fallback. Null means no SMS fallback yet. The claim is WHERE sms_fallback_at IS NULL so a duplicate webhook sends one SMS.';

COMMIT;
