-- Post-apply checks for 20261205150000_whatsapp_ticket_delivery.sql. Read-only.
-- Expect: columns=2, table_rls=true, anon_table_grants=0, rpc_exists=1, rpc_anon_exec=true
SELECT
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='orders' AND column_name IN ('whatsapp_opt_in','whatsapp_phone')) AS columns,
  (SELECT relrowsecurity FROM pg_class WHERE oid='public.whatsapp_messages'::regclass) AS table_rls,
  (SELECT count(*) FROM information_schema.role_table_grants
     WHERE table_schema='public' AND table_name='whatsapp_messages' AND grantee IN ('anon','authenticated')) AS anon_table_grants,
  (SELECT count(*) FROM pg_proc WHERE proname='set_order_whatsapp_opt_in' AND pronamespace='public'::regnamespace) AS rpc_exists,
  has_function_privilege('anon','public.set_order_whatsapp_opt_in(uuid,boolean,text,uuid)','EXECUTE') AS rpc_anon_exec;
