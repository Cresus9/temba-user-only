-- Read-only checks after applying 20261216090000_ticket_links.sql (expect: t, t, 0, f, f).
SELECT to_regclass('public.ticket_links') IS NOT NULL AS table_exists;
SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ticket_links'::regclass;
SELECT count(*) AS policies FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ticket_links';
SELECT has_table_privilege('anon', 'public.ticket_links', 'SELECT') AS anon_select;
SELECT has_table_privilege('authenticated', 'public.ticket_links', 'SELECT') AS auth_select;
