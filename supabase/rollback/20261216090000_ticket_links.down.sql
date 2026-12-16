-- Rollback for 20261216090000_ticket_links.sql. Drops every ticket link (WhatsApp buttons already
-- sent then show « Ce lien n'est plus valide »). Nothing else depends on this table.
BEGIN;
DROP TABLE IF EXISTS public.ticket_links;
COMMIT;
