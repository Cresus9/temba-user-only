\set ON_ERROR_STOP 1
\pset footer off
-- Synthetic data only (scratch DB). Ouagadougou = UTC.
TRUNCATE notification_queue, notifications, tickets, orders, events, event_dates, ticket_types, abandoned_checkouts, profiles, notification_preferences, venues, auth.users;
UPDATE notification_settings SET value = '"2020-01-01T00:00:00Z"' WHERE key = 'cutover_at';
UPDATE notification_settings SET value = '"live"' WHERE key = 'worker_mode';
INSERT INTO auth.users(id,email) SELECT ('00000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid, 'u'||i||'@example.com' FROM generate_series(1,15) i;
INSERT INTO profiles(user_id,status) SELECT id,'ACTIVE' FROM auth.users;
-- E1: starts in 18h (24h window). E2: future, on sale. E3: Bobo, published 1h ago, on sale. E4: Bobo, sales off.
INSERT INTO events(id,title,slug,city,date,time,status,venue,image_url,timezone,published_date,created_at) VALUES
 ('e0000000-0000-0000-0000-000000000001','Concert Test','concert-test','Ouagadougou',(now()+interval '18 hours')::date,to_char(now()+interval '18 hours','HH24:MI'),'PUBLISHED','Palais des Sports','https://cdn.example.com/e1.jpg','Africa/Ouagadougou',now()-interval '30 days',now()-interval '30 days'),
 ('e0000000-0000-0000-0000-000000000002','Festival Test','festival-test','Ouagadougou',current_date+10,'20:00','PUBLISHED','CENASA',NULL,'Africa/Ouagadougou',now()-interval '30 days',now()-interval '30 days'),
 ('e0000000-0000-0000-0000-000000000003','Nuit Bobo','nuit-bobo','Bobo-Dioulasso',current_date+12,'21:30','PUBLISHED','Maison de la Culture','https://cdn.example.com/e3.jpg','Africa/Ouagadougou',now()-interval '1 hour',now()-interval '2 days'),
 ('e0000000-0000-0000-0000-000000000004','Bobo sans ventes','bobo-off','Bobo-Dioulasso',current_date+12,'21:30','PUBLISHED','X',NULL,'Africa/Ouagadougou',now()-interval '1 hour',now()-interval '2 days'),
 ('e0000000-0000-0000-0000-000000000005','Ancien Bobo','ancien','Bobo-Dioulasso',current_date-40,'21:30','PUBLISHED','X',NULL,'Africa/Ouagadougou',now()-interval '60 days',now()-interval '60 days');
INSERT INTO ticket_types(event_id,price,available,sales_enabled) VALUES
 ('e0000000-0000-0000-0000-000000000002',2000,10,true),
 ('e0000000-0000-0000-0000-000000000003',0,50,true),('e0000000-0000-0000-0000-000000000003',5000,50,true),('e0000000-0000-0000-0000-000000000003',1500,0,true),
 ('e0000000-0000-0000-0000-000000000004',3000,10,false);
-- Members: u1 one ticket, u2 two tickets, u3 one ticket (and also bought as guest with same address).
INSERT INTO orders(id,user_id,event_id,status,guest_email,created_at) VALUES
 ('a0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','COMPLETED',NULL,now()-interval '2 days'),
 ('a0000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000001','COMPLETED',NULL,now()-interval '2 days'),
 ('a0000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003','e0000000-0000-0000-0000-000000000001','COMPLETED',NULL,now()-interval '2 days'),
 ('a0000000-0000-0000-0000-000000000011',NULL,'e0000000-0000-0000-0000-000000000001','COMPLETED','Guest1@Example.com',now()-interval '2 days'),
 ('a0000000-0000-0000-0000-000000000012',NULL,'e0000000-0000-0000-0000-000000000001','COMPLETED','x123@temba.temp',now()-interval '2 days'),
 ('a0000000-0000-0000-0000-000000000013',NULL,'e0000000-0000-0000-0000-000000000001','COMPLETED','u3@example.com',now()-interval '2 days'),
 ('a0000000-0000-0000-0000-000000000014',NULL,'e0000000-0000-0000-0000-000000000001','AWAITING_PAYMENT','pending@example.com',now()-interval '2 days'),
 -- city history: u7 last Bobo; u8 Bobo but promotions_off; u9 Bobo push off; u10 Bobo recent promo push; u11 Bobo then Ouaga; u12 Bobo + holds E3
 ('a0000000-0000-0000-0000-000000000027','00000000-0000-0000-0000-000000000007','e0000000-0000-0000-0000-000000000005','COMPLETED',NULL,now()-interval '40 days'),
 ('a0000000-0000-0000-0000-000000000028','00000000-0000-0000-0000-000000000008','e0000000-0000-0000-0000-000000000005','COMPLETED',NULL,now()-interval '40 days'),
 ('a0000000-0000-0000-0000-000000000029','00000000-0000-0000-0000-000000000009','e0000000-0000-0000-0000-000000000005','COMPLETED',NULL,now()-interval '40 days'),
 ('a0000000-0000-0000-0000-000000000030','00000000-0000-0000-0000-000000000010','e0000000-0000-0000-0000-000000000005','COMPLETED',NULL,now()-interval '40 days'),
 ('a0000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000011','e0000000-0000-0000-0000-000000000005','COMPLETED',NULL,now()-interval '40 days'),
 ('a0000000-0000-0000-0000-000000000032','00000000-0000-0000-0000-000000000011','e0000000-0000-0000-0000-000000000002','COMPLETED',NULL,now()-interval '5 days'),
 ('a0000000-0000-0000-0000-000000000033','00000000-0000-0000-0000-000000000012','e0000000-0000-0000-0000-000000000005','COMPLETED',NULL,now()-interval '40 days');
INSERT INTO tickets(id,order_id,event_id,user_id,status,created_at) VALUES
 ('b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000003','e0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000003','VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000011','a0000000-0000-0000-0000-000000000011','e0000000-0000-0000-0000-000000000001',NULL,'VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000012','a0000000-0000-0000-0000-000000000012','e0000000-0000-0000-0000-000000000001',NULL,'VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000013','a0000000-0000-0000-0000-000000000013','e0000000-0000-0000-0000-000000000001',NULL,'VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000014','a0000000-0000-0000-0000-000000000014','e0000000-0000-0000-0000-000000000001',NULL,'VALID',now()-interval '2 days'),
 ('b0000000-0000-0000-0000-000000000033','a0000000-0000-0000-0000-000000000033','e0000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000012','VALID',now()-interval '1 hour');
INSERT INTO notification_preferences(user_id,push,types) VALUES
 ('00000000-0000-0000-0000-000000000008',true,ARRAY['promotions_off']),
 ('00000000-0000-0000-0000-000000000009',false,ARRAY[]::text[]);
INSERT INTO notification_queue(user_id,delivery_method,status,metadata,created_at,sent_at) VALUES
 ('00000000-0000-0000-0000-000000000010','push','sent','{"kind":"event_promo"}',now()-interval '1 day',now()-interval '1 day');

\echo '=== A. reminders (expect created_24h=3, created_guest_24h=1: Guest1 only; temp, pending-payment and u3-duplicate skipped)'
SELECT notif_enqueue_event_reminders();
SELECT coalesce(user_id::text,'GUEST '||(metadata->>'to_email')) who, delivery_method, metadata->>'ticket_id' ticket_id, metadata->>'tickets_count' n
  FROM notification_queue WHERE metadata->>'kind'='event_reminder_24h' ORDER BY 1,2;
SELECT DISTINCT title, message FROM notifications WHERE type='event_reminder_24h';
\echo '--- claim batch: guest row gets title/message/url/email from metadata, defaults prefs'
SELECT delivery_method, user_id, title, left(message,60) msg, action_url, email, prefs->>'email' pref_email, email_sent_24h
  FROM notif_claim_batch(50) WHERE user_id IS NULL;
\echo '--- second run: no duplicates (expect 0/0)'
SELECT notif_enqueue_event_reminders();

\echo '=== B. second abandoned-checkout (expect 1: u4; u5 sold out, u6 bought, u13 too old, u14 first skipped by prefs)'
UPDATE ticket_types SET available = 10 WHERE event_id='e0000000-0000-0000-0000-000000000002';
INSERT INTO events(id,title,slug,city,date,time,status,timezone,created_at) VALUES ('e0000000-0000-0000-0000-000000000006','Complet','complet','Ouagadougou',current_date+5,'20:00','PUBLISHED','Africa/Ouagadougou',now());
INSERT INTO ticket_types(event_id,price,available,sales_enabled) VALUES ('e0000000-0000-0000-0000-000000000006',1000,0,true);
INSERT INTO abandoned_checkouts(id,user_id,event_id,completed,reminder_sent,reminder_sent_at,created_at) VALUES
 ('c0000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000004','e0000000-0000-0000-0000-000000000002',false,true,now()-interval '23 hours',now()-interval '24 hours'),
 ('c0000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000005','e0000000-0000-0000-0000-000000000006',false,true,now()-interval '23 hours',now()-interval '24 hours'),
 ('c0000000-0000-0000-0000-000000000006','00000000-0000-0000-0000-000000000006','e0000000-0000-0000-0000-000000000002',false,true,now()-interval '23 hours',now()-interval '24 hours'),
 ('c0000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000013','e0000000-0000-0000-0000-000000000002',false,true,now()-interval '60 hours',now()-interval '61 hours'),
 ('c0000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000014','e0000000-0000-0000-0000-000000000002',false,true,now()-interval '23 hours',now()-interval '24 hours');
INSERT INTO notification_queue(user_id,delivery_method,status,dedupe_key,created_at) SELECT ac.user_id,'in_app','sent','abandoned_checkout:'||ac.id||':in_app',now()-interval '23 hours'
  FROM abandoned_checkouts ac WHERE ac.id <> 'c0000000-0000-0000-0000-000000000014';
INSERT INTO orders(user_id,event_id,status,created_at) VALUES ('00000000-0000-0000-0000-000000000006','e0000000-0000-0000-0000-000000000002','COMPLETED',now()-interval '10 hours');
SELECT notif_enqueue_abandoned_checkouts_second() AS created;
SELECT n.user_id, n.title, n.message FROM notifications n WHERE n.metadata->>'reminder_number'='2';
SELECT notif_enqueue_abandoned_checkouts_second() AS created_second_run;

\echo '=== C. event change on E1 (expect members 3 + guests 1: Guest1; u3 address not e-mailed twice)'
UPDATE events SET time = '23:45' WHERE id='e0000000-0000-0000-0000-000000000001';
SELECT coalesce(user_id::text,'GUEST '||(metadata->>'to_email')) who, delivery_method, status, metadata->>'ticket_id' ticket_id
  FROM notification_queue WHERE metadata->>'kind'='event_changed' ORDER BY 1,2;
SELECT DISTINCT title, message FROM notifications WHERE type='event_changed';
SELECT DISTINCT metadata->>'message' guest_message FROM notification_queue WHERE metadata->>'kind'='event_changed' AND user_id IS NULL;
\echo '--- second edit (venue) supersedes pending push/e-mail of the first'
UPDATE events SET venue = 'Stade du 4 Août' WHERE id='e0000000-0000-0000-0000-000000000001';
SELECT metadata->>'change' IS NOT NULL has_sig, status, error_message, count(*) FROM notification_queue
 WHERE metadata->>'kind'='event_changed' AND delivery_method IN ('push','email') GROUP BY 1,2,3 ORDER BY 2;
SELECT DISTINCT message FROM notifications WHERE type='event_changed' AND message LIKE '%lieu%';
\echo '--- no-op edits (same values / title only): nothing new'
SELECT count(*) before_cnt FROM notification_queue WHERE metadata->>'kind'='event_changed' \gset
UPDATE events SET venue = 'Stade du 4 Août', title = 'Concert Test' WHERE id='e0000000-0000-0000-0000-000000000001';
SELECT count(*) - :before_cnt AS new_rows FROM notification_queue WHERE metadata->>'kind'='event_changed';
\echo '--- cancellation while event_cancel_alerts_enabled=false: nothing'
UPDATE events SET status='CANCELLED' WHERE id='e0000000-0000-0000-0000-000000000001';
SELECT count(*) cancelled_rows FROM notification_queue WHERE metadata->>'kind'='event_cancelled';
\echo '--- re-publish (no alert), enable switch, cancel again: members+guest alerted, pending reminders cancelled'
UPDATE events SET status='PUBLISHED' WHERE id='e0000000-0000-0000-0000-000000000001';
UPDATE notification_settings SET value='true' WHERE key='event_cancel_alerts_enabled';
UPDATE events SET status='CANCELLED' WHERE id='e0000000-0000-0000-0000-000000000001';
SELECT coalesce(user_id::text,'GUEST') who, delivery_method, status FROM notification_queue WHERE metadata->>'kind'='event_cancelled' ORDER BY 1,2;
SELECT DISTINCT title, message FROM notifications WHERE type='event_cancelled';
SELECT status, error_message, count(*) FROM notification_queue WHERE metadata->>'kind'='event_reminder_24h' AND delivery_method<>'in_app' GROUP BY 1,2;
\echo '--- past event edit: nothing'
SELECT count(*) before_cnt FROM notification_queue \gset
UPDATE events SET time='10:00' WHERE id='e0000000-0000-0000-0000-000000000005';
SELECT count(*) - :before_cnt AS new_rows FROM notification_queue;

\echo '=== D. multi-date event: one date moved'
INSERT INTO events(id,title,slug,city,date,time,status,timezone,created_at) VALUES ('e0000000-0000-0000-0000-000000000007','Festival 3 jours','fest3','Ouagadougou',current_date+20,'18:00','PUBLISHED','Africa/Ouagadougou',now());
INSERT INTO event_dates(id,event_id,date,start_time,status) VALUES ('d0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000007',current_date+20,'18:00','ACTIVE'),('d0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000007',current_date+21,'18:00','ACTIVE');
INSERT INTO tickets(id,event_id,event_date_id,user_id,status,created_at) VALUES ('b0000000-0000-0000-0000-000000000071','e0000000-0000-0000-0000-000000000007','d0000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','VALID',now()),('b0000000-0000-0000-0000-000000000072','e0000000-0000-0000-0000-000000000007','d0000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','VALID',now());
UPDATE event_dates SET start_time='19:30' WHERE id='d0000000-0000-0000-0000-000000000001';
SELECT user_id, title, message FROM notifications WHERE metadata->>'event_id'='e0000000-0000-0000-0000-000000000007';

\echo '=== E. new event in your city: dry run then real (expect E3 only; u7 push, u9 in-app (push off), u10 in-app (recent promo); u8 opted out, u11 now Ouaga, u12 holder excluded)'
SELECT jsonb_pretty(notif_enqueue_new_event_city(true));
SELECT jsonb_pretty(notif_enqueue_new_event_city(false));
SELECT n.user_id, string_agg(q.delivery_method||'@'||to_char(q.scheduled_for AT TIME ZONE 'UTC','HH24:MI'), ',' ORDER BY q.delivery_method) channels
  FROM notifications n JOIN notification_queue q ON q.notification_id=n.id WHERE n.type='new_event_city' GROUP BY 1 ORDER BY 1;
SELECT DISTINCT title, message FROM notifications WHERE type='new_event_city';
\echo '--- rerun: no duplicates'
SELECT notif_enqueue_new_event_city(false)->'events';
\echo '--- admin promo gap now counts new_event_city (u7 push_skipped_recent expected)'
SELECT set_config('request.jwt.claims','{"role":"service_role"}',false) IS NOT NULL ok;
SELECT admin_send_event_promo('e0000000-0000-0000-0000-000000000003','Test','Test',true,'city',true,true) - 'scheduled_for';
