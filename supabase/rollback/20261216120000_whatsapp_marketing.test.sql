-- Read-only checks after applying 20261216120000_whatsapp_marketing.sql (expect: t, t, 0, f, f, t).
SELECT to_regclass('public.whatsapp_marketing_contacts') IS NOT NULL AS table_exists;
SELECT relrowsecurity FROM pg_class WHERE oid = 'public.whatsapp_marketing_contacts'::regclass;
SELECT count(*) AS policies FROM pg_policies WHERE schemaname = 'public' AND tablename = 'whatsapp_marketing_contacts';
SELECT has_table_privilege('anon', 'public.whatsapp_marketing_contacts', 'SELECT') AS anon_select;
SELECT has_table_privilege('authenticated', 'public.whatsapp_marketing_contacts', 'SELECT') AS auth_select;
SELECT bool_and(kind = 'ticket') AS existing_rows_are_ticket FROM public.whatsapp_messages;
