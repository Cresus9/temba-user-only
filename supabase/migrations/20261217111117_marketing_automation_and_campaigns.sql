-- ===========================================================================
-- 002_marketing_automation_and_campaigns.sql  (APPLIED as marketing_automation_and_campaigns)
-- Temba-EU (wlyncuwbzhzjafmqozcm)
--
-- Strictly additive: adds a column, indexes, functions, tables, views and one
-- cron job. No existing table data is changed. The only existing object
-- redefined is the view public.marketing_contact_segments, which keeps all 34
-- existing columns with the same names, types and order, and adds "tags" at the end.
-- Idempotent: safe to run more than once.
-- Requires 001 (marketing_contacts_crm, applied as 20261217104229).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1) Hourly auto-sync (pg_cron 1.6.4 is installed on Temba-EU)
--    Runs as postgres from a direct DB session, which sync_marketing_contacts() allows.
-- ---------------------------------------------------------------------------
do $cron$
declare
  v_jobid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    for v_jobid in execute $q$select jobid from cron.job where jobname = 'sync-marketing-contacts-hourly'$q$
    loop
      perform cron.unschedule(v_jobid);
    end loop;
    perform cron.schedule('sync-marketing-contacts-hourly', '15 * * * *', 'select public.sync_marketing_contacts();');
  else
    raise notice 'pg_cron not installed: schedule sync_marketing_contacts() from an external scheduler instead';
  end if;
end
$cron$;
-- Fallback if pg_cron were unavailable: call public.sync_marketing_contacts() hourly
-- from a Supabase scheduled Edge Function, or manually / from the admin portal.

-- ---------------------------------------------------------------------------
-- 2) Contact tags
-- ---------------------------------------------------------------------------
alter table public.marketing_contacts
  add column if not exists tags text[] not null default '{}';

create index if not exists marketing_contacts_tags_idx
  on public.marketing_contacts using gin (tags);

-- normalize: lowercase, trim, drop null/empty, dedupe, sorted
create or replace function public.mc_norm_tags(p_tags text[])
returns text[] language sql immutable set search_path = public, pg_temp as $f$
  select coalesce(array_agg(distinct t order by t), '{}'::text[])
  from (select lower(btrim(x)) as t from unnest(coalesce(p_tags, '{}'::text[])) x) s
  where t <> ''
$f$;

create or replace function public.mc_require_marketing_admin()
returns void language plpgsql stable security definer set search_path = public, pg_temp as $f$
begin
  if not (
       coalesce(auth.role(), '') = 'service_role'
       or (coalesce(auth.role(), '') = '' and current_setting('request.jwt.claims', true) is null)
       or coalesce(public.is_admin(auth.uid()), false)
     ) then
    raise exception 'marketing CRM: admin or service_role required' using errcode = '42501';
  end if;
end;
$f$;

create or replace function public.add_marketing_contact_tags(contact_ids uuid[], new_tags text[])
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  v_tags text[] := public.mc_norm_tags(new_tags);
  v_count integer;
begin
  perform public.mc_require_marketing_admin();
  if coalesce(array_length(contact_ids, 1), 0) = 0 or coalesce(array_length(v_tags, 1), 0) = 0 then
    return 0;
  end if;
  update public.marketing_contacts m
     set tags = public.mc_norm_tags(m.tags || v_tags)
   where m.id = any(contact_ids)
     and not (m.tags @> v_tags);
  get diagnostics v_count = row_count;
  return v_count;
end;
$f$;

create or replace function public.remove_marketing_contact_tags(contact_ids uuid[], drop_tags text[])
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  v_tags text[] := public.mc_norm_tags(drop_tags);
  v_count integer;
begin
  perform public.mc_require_marketing_admin();
  if coalesce(array_length(contact_ids, 1), 0) = 0 or coalesce(array_length(v_tags, 1), 0) = 0 then
    return 0;
  end if;
  update public.marketing_contacts m
     set tags = coalesce((select array_agg(t order by t) from unnest(m.tags) t where t <> all(v_tags)), '{}'::text[])
   where m.id = any(contact_ids)
     and m.tags && v_tags;
  get diagnostics v_count = row_count;
  return v_count;
end;
$f$;

revoke all on function public.mc_norm_tags(text[]) from public, anon;
grant execute on function public.mc_norm_tags(text[]) to authenticated, service_role;
revoke all on function public.mc_require_marketing_admin() from public, anon, authenticated;
grant execute on function public.mc_require_marketing_admin() to service_role;
revoke all on function public.add_marketing_contact_tags(uuid[], text[]) from public, anon;
revoke all on function public.remove_marketing_contact_tags(uuid[], text[]) from public, anon;
grant execute on function public.add_marketing_contact_tags(uuid[], text[]) to authenticated, service_role;
grant execute on function public.remove_marketing_contact_tags(uuid[], text[]) to authenticated, service_role;

-- segments view: same 34 columns, plus tags at the end
create or replace view public.marketing_contact_segments
with (security_invoker = true) as
with 
prof_auth as (
  select p.id as profile_id, p.user_id as auth_id from public.profiles p
),
contact_auth as (
  select c.id::text as ckey, c.user_id as auth_id from public.marketing_contacts c where c.user_id is not null
),
contact_email as (
  select id::text as ckey, email from public.marketing_contacts where email is not null
  union
  select c.id::text as ckey, lower(btrim(p.email)) from public.marketing_contacts c join public.profiles p on p.user_id = c.user_id
   where p.email is not null and btrim(p.email) <> ''
),
contact_phone8 as (
  select id::text as ckey, right(regexp_replace(phone_e164, '[^0-9]', '', 'g'), 8) as p8 from public.marketing_contacts where phone_e164 is not null
  union
  select c.id::text as ckey, right(public.mc_phone_digits(p.phone), 8) from public.marketing_contacts c join public.profiles p on p.user_id = c.user_id
   where length(public.mc_phone_digits(p.phone)) >= 8
  union
  select c.id::text as ckey, right(public.mc_phone_digits(c.raw_phone), 8) from public.marketing_contacts c
   where c.raw_phone is not null and length(public.mc_phone_digits(c.raw_phone)) >= 8
),
order_keys as (
  select o.id as order_id, o.user_id, o.status, o.total, o.created_at, o.payment_method, o.event_id,
    lower(btrim(coalesce(nullif(btrim(g.email), ''), nullif(btrim(o.guest_email), '')))) as g_email,
    right(public.mc_phone_digits(coalesce(nullif(btrim(o.whatsapp_phone), ''), nullif(btrim(g.phone), ''))), 8) as g_p8
  from public.orders o
  left join public.guest_orders g on g.order_id = o.id
),
order_contact as (
  select ok.order_id, ca.ckey, 1 as mp from order_keys ok join contact_auth ca on ca.auth_id = ok.user_id where ok.user_id is not null
  union
  select ok.order_id, ce.ckey, 2 from order_keys ok join contact_email ce on ce.email = ok.g_email where ok.user_id is null and ok.g_email is not null
  union
  select ok.order_id, cp.ckey, 3 from order_keys ok join contact_phone8 cp on cp.p8 = ok.g_p8 where ok.user_id is null and length(ok.g_p8) = 8
),
order_contact_1 as (
  select distinct on (oc.order_id) oc.order_id, oc.ckey from order_contact oc join public.marketing_contacts mc on mc.id::text = oc.ckey order by oc.order_id, oc.mp, mc.sync_key
),
ord as (
  select oc.ckey, ok.* from order_contact_1 oc join order_keys ok on ok.order_id = oc.order_id
),
paid as (
  select ckey,
    count(*) filter (where status = 'COMPLETED' and coalesce(total, 0) > 0) as paid_orders_count,
    coalesce(sum(total) filter (where status = 'COMPLETED' and coalesce(total, 0) > 0), 0) as total_spend_xof,
    min(created_at) filter (where status = 'COMPLETED' and coalesce(total, 0) > 0) as first_paid_order_at,
    max(created_at) filter (where status = 'COMPLETED' and coalesce(total, 0) > 0) as last_paid_order_at,
    count(*) filter (where status = 'COMPLETED' and coalesce(total, 0) = 0) as free_orders_count,
    count(*) filter (where status = 'AWAITING_PAYMENT') as awaiting_orders_count,
    count(*) as any_orders_count
  from ord group by ckey
),
free_tk as (
  select ord.ckey, count(t.id) as free_tickets_count
  from ord ord join public.tickets t on t.order_id = ord.order_id
  where ord.status = 'COMPLETED' and (t.is_free_ticket or coalesce(ord.total, 0) = 0) and t.status <> 'CANCELLED'
  group by ord.ckey
),
city_rank as (
  select ord.ckey, initcap(lower(btrim(e.city))) as city,
         row_number() over (partition by ord.ckey order by count(*) desc, initcap(lower(btrim(e.city)))) rn
  from ord ord join public.events e on e.id = ord.event_id
  where ord.status = 'COMPLETED' and nullif(btrim(e.city), '') is not null
  group by ord.ckey, initcap(lower(btrim(e.city)))
),
cats as (
  select ord.ckey, array_agg(distinct cat.name order by cat.name) as top_categories
  from ord ord
  join public.event_category_relations r on r.event_id = ord.event_id
  join public.categories cat on cat.id = r.category_id
  where ord.status = 'COMPLETED'
  group by ord.ckey
),
pm_rank as (
  select ckey, pm, row_number() over (partition by ckey order by count(*) desc, pm) rn
  from (
    select ckey, case
      when lower(payment_method) like '%mobile%' then 'mobile_money'
      when lower(payment_method) like '%card%' then 'card'
      when upper(payment_method) = 'FREE_TICKET' then 'free'
      else 'other' end pm
    from ord where status = 'COMPLETED'
  ) s group by ckey, pm
),
aband as (
  select ca.ckey, count(*) filter (where not a.completed) as abandoned_open_count
  from public.abandoned_checkouts a join contact_auth ca on ca.auth_id = a.user_id
  group by ca.ckey
)
, base as (
  select
    c.id as contact_id,
    c.user_id,
    c.email,
    c.phone_e164,
    c.phone_valid,
    c.raw_phone,
    c.phone_invalid_reason,
    c.full_name,
    c.sources,
    c.email_opt_in,
    c.email_unsubscribed_at,
    c.whatsapp_opt_in,
    c.whatsapp_opted_out_at,
    c.is_internal_or_test,
    c.first_seen_at,
    c.last_seen_at,
    coalesce(p.paid_orders_count, 0)::int as paid_orders_count,
    coalesce(ft.free_tickets_count, 0)::int as free_tickets_count,
    coalesce(p.free_orders_count, 0)::int as free_orders_count,
    coalesce(p.total_spend_xof, 0) as total_spend_xof,
    p.first_paid_order_at,
    p.last_paid_order_at,
    case when p.last_paid_order_at is not null
         then floor(extract(epoch from (now() - p.last_paid_order_at)) / 86400)::int end as days_since_last_paid_order,
    coalesce(p.awaiting_orders_count, 0)::int as awaiting_orders_count,
    coalesce(ab.abandoned_open_count, 0)::int as abandoned_open_count,
    cr.city as top_city,
    coalesce(ct.top_categories, '{}'::text[]) as top_categories,
    pr.pm as preferred_payment_method
  from public.marketing_contacts c
  left join paid p on p.ckey = c.id::text
  left join free_tk ft on ft.ckey = c.id::text
  left join city_rank cr on cr.ckey = c.id::text and cr.rn = 1
  left join cats ct on ct.ckey = c.id::text
  left join pm_rank pr on pr.ckey = c.id::text and pr.rn = 1
  left join aband ab on ab.ckey = c.id::text
)
select
  b.*,
  case
    when b.paid_orders_count >= 2 then 'repeat_buyer'
    when b.paid_orders_count = 1 then 'one_time_buyer'
    when b.free_orders_count > 0 or b.free_tickets_count > 0 then 'free_only'
    when b.abandoned_open_count > 0 or b.awaiting_orders_count > 0 then 'abandoned_checkout'
    when b.user_id is not null then 'signed_up_no_order'
    else 'lead'
  end as lifecycle_segment,
  (b.paid_orders_count > 0 and b.last_paid_order_at < now() - interval '90 days') as is_dormant_90d,
  (b.paid_orders_count > 0 and b.last_paid_order_at < now() - interval '180 days') as is_dormant_180d,
  (b.phone_e164 is not null and b.whatsapp_opted_out_at is null) as is_reachable_whatsapp,
  (b.email is not null and b.email_unsubscribed_at is null and not b.is_internal_or_test) as is_reachable_email,
  case
    when (b.phone_e164 is not null and b.whatsapp_opted_out_at is null)
     and (b.email is not null and b.email_unsubscribed_at is null and not b.is_internal_or_test) then 'both'
    when (b.phone_e164 is not null and b.whatsapp_opted_out_at is null) then 'whatsapp'
    when (b.email is not null and b.email_unsubscribed_at is null and not b.is_internal_or_test) then 'email'
    else 'none'
  end as best_channel,
  c_tags.tags
from base b
join public.marketing_contacts c_tags on c_tags.id = b.contact_id;

revoke all on public.marketing_contact_segments from public, anon;
grant select on public.marketing_contact_segments to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3) Campaigns
-- ---------------------------------------------------------------------------
create table if not exists public.marketing_campaigns (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  channel         text not null,
  status          text not null default 'draft',
  event_id        uuid references public.events(id) on delete set null,
  segment_filter  jsonb not null default '{}'::jsonb,
  subject         text,
  template_name   text,
  from_address    text,
  scheduled_at    timestamptz,
  sent_at         timestamptz,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint marketing_campaigns_channel_check check (channel in ('email', 'whatsapp')),
  constraint marketing_campaigns_status_check check (status in ('draft', 'scheduled', 'sending', 'sent', 'canceled'))
);

create index if not exists marketing_campaigns_event_idx on public.marketing_campaigns (event_id);
create index if not exists marketing_campaigns_status_idx on public.marketing_campaigns (status);

drop trigger if exists marketing_campaigns_set_updated_at on public.marketing_campaigns;
create trigger marketing_campaigns_set_updated_at
  before update on public.marketing_campaigns
  for each row execute function public.mc_set_updated_at();

-- ---------------------------------------------------------------------------
-- 4) Campaign sends (one row per contact per campaign)
--    WhatsApp: provider_message_id = whatsapp_messages.wa_message_id, and
--    whatsapp_message_id optionally links to that whatsapp_messages row (no duplication).
--    Email: provider_message_id = Resend email id.
-- ---------------------------------------------------------------------------
create table if not exists public.marketing_campaign_sends (
  id                   uuid primary key default gen_random_uuid(),
  campaign_id          uuid not null references public.marketing_campaigns(id) on delete cascade,
  contact_id           uuid not null references public.marketing_contacts(id) on delete cascade,
  channel              text not null,
  destination          text,
  provider             text,
  provider_message_id  text,
  whatsapp_message_id  uuid references public.whatsapp_messages(id) on delete set null,
  status               text not null default 'queued',
  error_message        text,
  sent_at              timestamptz,
  delivered_at         timestamptz,
  opened_at            timestamptz,
  clicked_at           timestamptz,
  read_at              timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint marketing_campaign_sends_campaign_contact_key unique (campaign_id, contact_id),
  constraint marketing_campaign_sends_channel_check check (channel in ('email', 'whatsapp')),
  constraint marketing_campaign_sends_provider_check check (provider is null or provider in ('resend', 'whatsapp_cloud')),
  constraint marketing_campaign_sends_status_check check (status in ('queued', 'sent', 'delivered', 'opened', 'clicked', 'read', 'bounced', 'failed', 'opted_out'))
);

create index if not exists marketing_campaign_sends_contact_idx on public.marketing_campaign_sends (contact_id);
create index if not exists marketing_campaign_sends_provider_msg_idx on public.marketing_campaign_sends (provider_message_id) where provider_message_id is not null;
create index if not exists marketing_campaign_sends_wa_idx on public.marketing_campaign_sends (whatsapp_message_id) where whatsapp_message_id is not null;

drop trigger if exists marketing_campaign_sends_set_updated_at on public.marketing_campaign_sends;
create trigger marketing_campaign_sends_set_updated_at
  before update on public.marketing_campaign_sends
  for each row execute function public.mc_set_updated_at();

-- RLS
alter table public.marketing_campaigns enable row level security;
alter table public.marketing_campaign_sends enable row level security;

revoke all on public.marketing_campaigns from public, anon;
revoke all on public.marketing_campaign_sends from public, anon;
grant select, insert, update, delete on public.marketing_campaigns to authenticated;
grant select, insert, update, delete on public.marketing_campaign_sends to authenticated;
grant all on public.marketing_campaigns to service_role;
grant all on public.marketing_campaign_sends to service_role;

drop policy if exists marketing_campaigns_admin_all on public.marketing_campaigns;
create policy marketing_campaigns_admin_all
  on public.marketing_campaigns for all to authenticated
  using (public.is_admin((select auth.uid())))
  with check (public.is_admin((select auth.uid())));

drop policy if exists marketing_campaign_sends_admin_all on public.marketing_campaign_sends;
create policy marketing_campaign_sends_admin_all
  on public.marketing_campaign_sends for all to authenticated
  using (public.is_admin((select auth.uid())))
  with check (public.is_admin((select auth.uid())));

-- ---------------------------------------------------------------------------
-- 5) Campaign performance (admin/service_role through security_invoker + RLS)
--    Funnel counts are cumulative: a "read" send also counts as delivered and sent.
--    Attribution: completed paid orders (total > 0) placed by a contacted buyer
--    within 7 days after that buyer's send, optionally limited to campaign.event_id.
--    Buyer matching reuses the segments logic: account orders by user_id; guest
--    orders by guest email, then by last 8 phone digits.
-- ---------------------------------------------------------------------------
create or replace view public.marketing_campaign_performance
with (security_invoker = true) as
with contact_auth as (
  select c.id as contact_id, c.user_id as auth_id
  from public.marketing_contacts c
  where c.user_id is not null
),
contact_email as (
  select c.id as contact_id, c.email
  from public.marketing_contacts c
  where c.email is not null
  union
  select c.id, lower(btrim(p.email))
  from public.marketing_contacts c
  join public.profiles p on p.user_id = c.user_id
  where p.email is not null and btrim(p.email) <> ''
),
contact_phone8 as (
  select c.id as contact_id, right(regexp_replace(c.phone_e164, '[^0-9]', '', 'g'), 8) as p8
  from public.marketing_contacts c
  where c.phone_e164 is not null
  union
  select c.id, right(public.mc_phone_digits(p.phone), 8)
  from public.marketing_contacts c
  join public.profiles p on p.user_id = c.user_id
  where length(public.mc_phone_digits(p.phone)) >= 8
  union
  select c.id, right(public.mc_phone_digits(c.raw_phone), 8)
  from public.marketing_contacts c
  where c.raw_phone is not null and length(public.mc_phone_digits(c.raw_phone)) >= 8
),
order_keys as (
  select o.id as order_id, o.user_id, o.event_id, o.total, o.created_at,
    lower(btrim(coalesce(nullif(btrim(g.email), ''), nullif(btrim(o.guest_email), '')))) as g_email,
    right(public.mc_phone_digits(coalesce(nullif(btrim(o.whatsapp_phone), ''), nullif(btrim(g.phone), ''))), 8) as g_p8
  from public.orders o
  left join public.guest_orders g on g.order_id = o.id
  where o.status = 'COMPLETED' and coalesce(o.total, 0) > 0
),
order_contact as (
  select ok.order_id, ca.contact_id, 1 as mp from order_keys ok join contact_auth ca on ca.auth_id = ok.user_id where ok.user_id is not null
  union
  select ok.order_id, ce.contact_id, 2 from order_keys ok join contact_email ce on ce.email = ok.g_email where ok.user_id is null and ok.g_email is not null
  union
  select ok.order_id, cp.contact_id, 3 from order_keys ok join contact_phone8 cp on cp.p8 = ok.g_p8 where ok.user_id is null and length(ok.g_p8) = 8
),
order_contact_1 as (
  select distinct on (oc.order_id) oc.order_id, oc.contact_id
  from order_contact oc
  join public.marketing_contacts mc on mc.id = oc.contact_id
  order by oc.order_id, oc.mp, mc.sync_key
),
contacted as (
  select s.campaign_id, s.contact_id,
         coalesce(s.sent_at, s.delivered_at, c.sent_at) as sent_at
  from public.marketing_campaign_sends s
  join public.marketing_campaigns c on c.id = s.campaign_id
  where s.status in ('sent', 'delivered', 'opened', 'clicked', 'read')
),
attributed as (
  select distinct ct.campaign_id, ok.order_id, ok.total
  from contacted ct
  join public.marketing_campaigns c on c.id = ct.campaign_id
  join order_contact_1 oc on oc.contact_id = ct.contact_id
  join order_keys ok on ok.order_id = oc.order_id
  where ct.sent_at is not null
    and ok.created_at >= ct.sent_at
    and ok.created_at < ct.sent_at + interval '7 days'
    and (c.event_id is null or ok.event_id = c.event_id)
),
send_stats as (
  select s.campaign_id,
    count(*) as recipients,
    count(*) filter (where s.status = 'queued') as queued,
    count(*) filter (where s.status in ('sent', 'delivered', 'opened', 'clicked', 'read') or s.sent_at is not null) as sent,
    count(*) filter (where s.status in ('delivered', 'opened', 'clicked', 'read') or s.delivered_at is not null or s.read_at is not null) as delivered,
    count(*) filter (where s.status in ('opened', 'clicked') or s.opened_at is not null or s.clicked_at is not null) as opened,
    count(*) filter (where s.status = 'clicked' or s.clicked_at is not null) as clicked,
    count(*) filter (where s.status = 'read' or s.read_at is not null) as read,
    count(*) filter (where s.status in ('failed', 'bounced')) as failed,
    count(*) filter (where s.status = 'opted_out') as opted_out
  from public.marketing_campaign_sends s
  group by s.campaign_id
),
attr_stats as (
  select campaign_id, count(*) as attributed_paid_orders, coalesce(sum(total), 0) as attributed_revenue_xof
  from attributed
  group by campaign_id
)
select
  c.id as campaign_id,
  c.name,
  c.channel,
  c.status,
  c.event_id,
  c.scheduled_at,
  c.sent_at,
  coalesce(ss.recipients, 0)::int as recipients,
  coalesce(ss.queued, 0)::int as queued,
  coalesce(ss.sent, 0)::int as sent,
  coalesce(ss.delivered, 0)::int as delivered,
  coalesce(ss.opened, 0)::int as opened,
  coalesce(ss.clicked, 0)::int as clicked,
  coalesce(ss.read, 0)::int as read,
  coalesce(ss.failed, 0)::int as failed,
  coalesce(ss.opted_out, 0)::int as opted_out,
  coalesce(a.attributed_paid_orders, 0)::int as attributed_paid_orders,
  coalesce(a.attributed_revenue_xof, 0) as attributed_revenue_xof
from public.marketing_campaigns c
left join send_stats ss on ss.campaign_id = c.id
left join attr_stats a on a.campaign_id = c.id;

revoke all on public.marketing_campaign_performance from public, anon;
grant select on public.marketing_campaign_performance to authenticated, service_role;
