-- Rollback of 20261216120000_whatsapp_marketing.sql. Deletes the promo log rows and every marketing consent.
BEGIN;
DELETE FROM public.whatsapp_messages WHERE kind = 'promo';
DROP INDEX IF EXISTS public.whatsapp_messages_promo_once;
DROP INDEX IF EXISTS public.whatsapp_messages_phone_idx;
ALTER TABLE public.whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_kind_shape_check;
ALTER TABLE public.whatsapp_messages DROP CONSTRAINT IF EXISTS whatsapp_messages_kind_check;
ALTER TABLE public.whatsapp_messages
  DROP COLUMN IF EXISTS contact_id,
  DROP COLUMN IF EXISTS event_id,
  DROP COLUMN IF EXISTS campaign,
  DROP COLUMN IF EXISTS kind;
ALTER TABLE public.whatsapp_messages ALTER COLUMN order_id SET NOT NULL;
DROP FUNCTION IF EXISTS public.set_whatsapp_marketing_opt_in(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.whatsapp_phone_country(text);
DROP TABLE IF EXISTS public.whatsapp_marketing_contacts;
COMMIT;
