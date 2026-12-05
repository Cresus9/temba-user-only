-- Rollback for 20261205150000_whatsapp_ticket_delivery.sql.
-- Drops the opt-in RPC, the message log (all rows) and the two orders columns (all opt-in data).
BEGIN;
DROP FUNCTION IF EXISTS public.set_order_whatsapp_opt_in(uuid, boolean, text, uuid);
DROP TABLE IF EXISTS public.whatsapp_messages;
ALTER TABLE public.orders
  DROP COLUMN IF EXISTS whatsapp_phone,
  DROP COLUMN IF EXISTS whatsapp_opt_in;
COMMIT;
