-- ===========================================================================
-- 001_marketing_contacts.sql  (APPLIED 20261217104229 as marketing_contacts_crm)
-- Temba-EU (wlyncuwbzhzjafmqozcm)
--
-- Strictly additive: creates NEW objects only. No existing table, view,
-- function, trigger, policy or row is altered.
-- Idempotent: safe to run more than once (IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS).
--
-- NOTE on marketing_contacts.user_id:
--   It stores the AUTH user id (auth.users.id), which is public.profiles.user_id.
--   public.profiles.id is a different uuid (0 of 1,300 rows have id = user_id),
--   and orders / tickets / abandoned_checkouts all reference the auth id.
--   So the FK targets public.profiles(user_id), which is UNIQUE, instead of profiles(id).
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- Normalization helpers (immutable, used by the sync and reusable for checks)
-- ---------------------------------------------------------------------------
create or replace function public.mc_norm_email(p_email text)
returns text language sql immutable set search_path = public, pg_temp as $f$
  select (case
    when p_email is null or btrim(p_email) = '' then null
    when lower(btrim(p_email)) !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then null
    when lower(btrim(p_email)) like '%@temba.temp' then null
    when split_part(lower(btrim(p_email)), '@', 2) ~ '(afritix|example\.com|example\.org|resend\.dev|guerrilla|mailinator|yopmail)' then null
    else lower(btrim(p_email)) end)
$f$;

create or replace function public.mc_is_internal_email(p_email text)
returns boolean language sql immutable set search_path = public, pg_temp as $f$
  select coalesce(split_part(lower(btrim(p_email)), '@', 2) ~ '(afritix|example\.com|example\.org|resend\.dev|guerrilla|mailinator|yopmail)', false)
$f$;

create or replace function public.mc_phone_digits(p_phone text)
returns text language sql immutable set search_path = public, pg_temp as $f$
  select (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
$f$;

-- E.164 or null. 8-digit BF local -> +226XXXXXXXX. +226 must have exactly 8 local digits not starting with 0.
-- Other countries: accepted if written with + or 00 (8-15 digits), or bare 10-15 digits.
create or replace function public.mc_norm_phone(p_phone text)
returns text language sql immutable set search_path = public, pg_temp as $f$
  select (case
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) = '' then null
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) = 8 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end),1) <> '0' then '+226' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) like '226%' and length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) = 11 and substr((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 4, 1) <> '0' then '+' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) like '226%' then null
    when left(btrim(p_phone), 1) = '+' or regexp_replace(btrim(p_phone), '[^0-9]', '', 'g') like '00%' then
      case when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) between 8 and 15 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 1) <> '0' then '+' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) end
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) between 10 and 15 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 1) <> '0' then '+' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
    else null end)
$f$;

create or replace function public.mc_phone_reason(p_phone text)
returns text language sql immutable set search_path = public, pg_temp as $f$
  select (case
    when coalesce(btrim(p_phone), '') = '' then null
    when (case
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) = '' then null
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) = 8 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end),1) <> '0' then '+226' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) like '226%' and length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) = 11 and substr((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 4, 1) <> '0' then '+' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) like '226%' then null
    when left(btrim(p_phone), 1) = '+' or regexp_replace(btrim(p_phone), '[^0-9]', '', 'g') like '00%' then
      case when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) between 8 and 15 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 1) <> '0' then '+' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) end
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) between 10 and 15 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 1) <> '0' then '+' || (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)
    else null end) is not null then null
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) like '226%' and length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) <> 11 then 'bf_wrong_length'
    when (case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end) like '2260%' then 'bf_invalid_prefix'
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) = 8 and left((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end), 1) = '0' then 'bf_invalid_prefix'
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) < 8 then 'too_short'
    when length((case when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') like '00%' then substr(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), 3) else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end)) > 15 then 'too_long'
    else 'unparseable' end)
$f$;

create or replace function public.mc_clean_name(p_name text)
returns text language sql immutable set search_path = public, pg_temp as $f$
  select (case when btrim(coalesce(p_name, '')) = '' then null
    when lower(btrim(p_name)) in ('invité', 'invite', 'guest', 'unknown', 'inconnu', 'utilisateur', 'user', 'n/a', '-') then null
    else btrim(p_name) end)
$f$;

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
create table if not exists public.marketing_contacts (
  id                      uuid primary key default gen_random_uuid(),
  -- stable identity used by the sync to find the same contact again ('P:<profile id>' or 'G:<source record>')
  sync_key                text unique,
  user_id                 uuid unique references public.profiles(user_id) on delete set null,
  email                   text,
  phone_e164              text,
  raw_phone               text,
  phone_valid             boolean not null default false,
  phone_invalid_reason    text,
  full_name               text,
  sources                 text[] not null default '{}',
  email_opt_in            boolean not null default false,
  email_unsubscribed_at   timestamptz,
  whatsapp_opt_in         boolean not null default false,
  whatsapp_opted_out_at   timestamptz,
  is_internal_or_test     boolean not null default false,
  first_seen_at           timestamptz,
  last_seen_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint marketing_contacts_email_normalized
    check (email is null or email = lower(btrim(email))),
  constraint marketing_contacts_phone_e164_format
    check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  constraint marketing_contacts_phone_valid_consistent
    check (phone_valid = (phone_e164 is not null))
);

create unique index if not exists marketing_contacts_email_uidx
  on public.marketing_contacts (lower(email)) where email is not null;
create unique index if not exists marketing_contacts_phone_uidx
  on public.marketing_contacts (phone_e164) where phone_e164 is not null;
create index if not exists marketing_contacts_sources_idx
  on public.marketing_contacts using gin (sources);

create or replace function public.mc_set_updated_at()
returns trigger language plpgsql set search_path = public, pg_temp as $f$
begin
  new.updated_at := now();
  return new;
end;
$f$;

drop trigger if exists marketing_contacts_set_updated_at on public.marketing_contacts;
create trigger marketing_contacts_set_updated_at
  before update on public.marketing_contacts
  for each row execute function public.mc_set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: admin-only (same check as existing admin policies: public.is_admin(auth.uid()))
-- service_role bypasses RLS and gets full access. anon gets nothing.
-- ---------------------------------------------------------------------------
alter table public.marketing_contacts enable row level security;

revoke all on public.marketing_contacts from public, anon;
grant select, insert, update, delete on public.marketing_contacts to authenticated;
grant all on public.marketing_contacts to service_role;

drop policy if exists marketing_contacts_admin_all on public.marketing_contacts;
create policy marketing_contacts_admin_all
  on public.marketing_contacts
  for all
  to authenticated
  using (public.is_admin((select auth.uid())))
  with check (public.is_admin((select auth.uid())));

-- ---------------------------------------------------------------------------
-- Sync: rebuilds the desired contact set from source tables (read-only on them)
-- and merges it into marketing_contacts. Idempotent. Never clears opt-outs.
-- ---------------------------------------------------------------------------
create or replace function public.sync_marketing_contacts()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_inserted int := 0;
  v_updated  int := 0;
  v_merged_guest_rows int := 0;
  v_total    int := 0;
  v_started  timestamptz := clock_timestamp();
begin
  -- caller must be service_role, the database owner (SQL editor / cron), or an admin
  if not (
       coalesce(auth.role(), '') = 'service_role'
       -- requests through the API carry a JWT role; direct DB sessions (SQL editor, migrations, cron) carry none
       or (coalesce(auth.role(), '') = '' and current_setting('request.jwt.claims', true) is null)
       or coalesce(public.is_admin(auth.uid()), false)
     ) then
    raise exception 'sync_marketing_contacts: admin or service_role required'
      using errcode = '42501';
  end if;

  -- serialize concurrent runs
  perform pg_advisory_xact_lock(hashtext('public.sync_marketing_contacts'));

  create temp table _mc_desired on commit drop as
  with obs_raw as (
  select 'profile'::text src, p.id::text src_id, p.id as profile_id, 1 as pri,
         p.email as email_raw, p.phone as phone_raw, p.name as name_raw,
         false as email_opt_in, null::timestamptz as email_unsub,
         false as wa_opt_in, null::timestamptz as wa_opt_out,
         p.created_at as seen_at, coalesce(p.updated_at, p.created_at) as seen_last
  from public.profiles p
  union all
  select case when o.user_id is null then 'guest_order' else 'paid_order' end, o.id::text,
         (select pr.id from public.profiles pr where pr.user_id = o.user_id), 2,
         coalesce(nullif(btrim(g.email), ''), nullif(btrim(o.guest_email), '')),
         coalesce(nullif(btrim(o.whatsapp_phone), ''), nullif(btrim(g.phone), '')),
         g.name,
         false, null,
         coalesce(o.whatsapp_opt_in, false), null,
         o.created_at, coalesce(o.updated_at, o.created_at)
  from public.orders o
  left join public.guest_orders g on g.order_id = o.id
  where o.user_id is null or g.id is not null or o.guest_email is not null or o.whatsapp_phone is not null or o.status = 'COMPLETED'
  union all
  select case when o.user_id is null then 'guest_order' else 'paid_order' end, 'pay:' || pm.id::text,
         (select pr.id from public.profiles pr where pr.user_id = coalesce(o.user_id, pm.user_id)), 3,
         coalesce(pm.metadata->>'email', pm.ipn_data->>'buyer_email'),
         coalesce(pm.metadata->>'phone', pm.ipn_data->>'phone'),
         null,
         false, null, false, null,
         pm.created_at, coalesce(pm.updated_at, pm.created_at)
  from public.payments pm
  left join public.orders o on o.id = pm.order_id
  where coalesce(pm.metadata->>'email', pm.ipn_data->>'buyer_email', pm.metadata->>'phone', pm.ipn_data->>'phone') is not null
  union all
  select 'free_claim', f.id::text, null, 4,
         f.recipient_email, f.recipient_phone, f.recipient_name,
         false, null, false, null,
         f.created_at, coalesce(f.claimed_at, f.updated_at, f.created_at)
  from public.pending_free_ticket_reservations f
  union all
  select 'newsletter', n.id::text, null, 5,
         n.email, null, null,
         (n.unsubscribed_at is null and upper(coalesce(n.status, 'ACTIVE')) = 'ACTIVE'), n.unsubscribed_at,
         false, null,
         coalesce(n.subscribed_at, n.created_at), coalesce(n.updated_at, n.created_at)
  from public.newsletter_subscriptions n
  union all
  select 'whatsapp_list', w.id::text,
         (select pr.id from public.profiles pr where pr.user_id = w.user_id), 6,
         null, w.phone, null,
         false, null,
         (w.opted_in_at is not null and w.opted_out_at is null), w.opted_out_at,
         coalesce(w.opted_in_at, w.created_at), coalesce(w.updated_at, w.created_at)
  from public.whatsapp_marketing_contacts w
  union all
  select 'ticket_transfer', t.id::text,
         (select pr.id from public.profiles pr where pr.user_id = t.recipient_id), 7,
         t.recipient_email, t.recipient_phone, t.recipient_name,
         false, null, false, null,
         t.created_at, coalesce(t.updated_at, t.created_at)
  from public.ticket_transfers t
),
obs as (
  select src, src_id, profile_id, pri,
         public.mc_norm_email(email_raw) as email,
         public.mc_is_internal_email(email_raw) as internal,
         public.mc_norm_phone(phone_raw) as phone,
         nullif(btrim(phone_raw), '') as raw_phone,
         public.mc_phone_reason(phone_raw) as phone_reason,
         public.mc_clean_name(name_raw) as full_name,
         email_opt_in, email_unsub, wa_opt_in, wa_opt_out, seen_at, seen_last
  from obs_raw
) ,
prof as (
  select profile_id, email, phone, raw_phone, seen_at from obs where src = 'profile'
),
prof_email_owner as (
  select distinct on (email) email, profile_id from prof where email is not null order by email, seen_at, profile_id
),
prof_phone_owner as (
  select distinct on (phone) phone, profile_id from prof where phone is not null order by phone, seen_at, profile_id
),
link as (
  select o.*,
    case
      when o.profile_id is not null then 'P:' || o.profile_id::text
      when eo.profile_id is not null then 'P:' || eo.profile_id::text
      when po.profile_id is not null then 'P:' || po.profile_id::text
      else null end as direct_key,
    (eo.profile_id is not null and po.profile_id is not null and eo.profile_id <> po.profile_id) as conflict
  from obs o
  left join prof_email_owner eo on eo.email = o.email
  left join prof_phone_owner po on po.phone = o.phone
  where o.src <> 'profile'
),
unres as (
  select (src || ':' || src_id) as oid, email, phone from link where direct_key is null
),
edges as (
  select a.oid as a, b.oid as b from unres a join unres b on a.email = b.email and a.oid <> b.oid where a.email is not null
  union
  select a.oid, b.oid from unres a join unres b on a.phone = b.phone and a.oid <> b.oid where a.phone is not null
),
reach as (
  with recursive r(a, b) as (
    select oid, oid from unres
    union
    select r.a, e.b from r join edges e on e.a = r.b
  )
  select a, min(b) as comp from r group by a
),
assigned as (
  select src, src_id, profile_id, pri, email, internal, phone, raw_phone, phone_reason, full_name,
         email_opt_in, email_unsub, wa_opt_in, wa_opt_out, seen_at, seen_last,
         'P:' || profile_id::text as ckey, false as conflict
  from obs where src = 'profile'
  union all
  select l.src, l.src_id, l.profile_id, l.pri, l.email, l.internal, l.phone, l.raw_phone, l.phone_reason, l.full_name,
         l.email_opt_in, l.email_unsub, l.wa_opt_in, l.wa_opt_out, l.seen_at, l.seen_last,
         coalesce(l.direct_key, 'G:' || r.comp), l.conflict
  from link l
  left join reach r on r.a = (l.src || ':' || l.src_id)
),
cand as (
  select a.*,
    case when a.email is not null and exists (select 1 from prof_email_owner eo where eo.email = a.email and 'P:' || eo.profile_id::text <> a.ckey) then null else a.email end as email_c,
    case when a.phone is not null and exists (select 1 from prof_phone_owner po where po.phone = a.phone and 'P:' || po.profile_id::text <> a.ckey) then null else a.phone end as phone_c,
    case when a.phone is not null and exists (select 1 from prof_phone_owner po where po.phone = a.phone and 'P:' || po.profile_id::text <> a.ckey) then true else false end as phone_dup_other
  from assigned a
),
agg as (
  select ckey,
    case when ckey like 'P:%' then substr(ckey, 3)::uuid end as profile_id,
    (array_agg(email_c order by pri, seen_at) filter (where email_c is not null))[1] as email,
    (array_agg(phone_c order by pri, seen_at) filter (where phone_c is not null))[1] as phone_e164,
    (array_agg(raw_phone order by pri, seen_at) filter (where raw_phone is not null and phone is null))[1] as raw_phone_bad,
    (array_agg(phone_reason order by pri, seen_at) filter (where raw_phone is not null and phone is null))[1] as phone_reason,
    (array_agg(raw_phone order by pri, seen_at) filter (where phone_dup_other))[1] as raw_phone_dup,
    (array_agg(full_name order by pri, seen_at) filter (where full_name is not null))[1] as full_name,
    array_agg(distinct src order by src) as sources,
    bool_or(email_opt_in) as email_opt_in,
    max(email_unsub) as email_unsubscribed_at,
    bool_or(wa_opt_in) as whatsapp_opt_in,
    max(wa_opt_out) as whatsapp_opted_out_at,
    bool_or(internal) as is_internal_or_test,
    min(seen_at) as first_seen_at,
    max(seen_last) as last_seen_at,
    bool_or(conflict) as had_conflict
  from cand c
  group by ckey
),
ranked as (
  select a.*,
    row_number() over (partition by email order by (profile_id is null), first_seen_at, ckey) as email_rn,
    row_number() over (partition by phone_e164 order by (profile_id is null), first_seen_at, ckey) as phone_rn
  from agg a
),
contacts as (
  select ckey, profile_id,
    case when email is not null and email_rn > 1 then null else email end as email,
    case when phone_e164 is not null and phone_rn > 1 then null else phone_e164 end as phone_e164,
    case
      when phone_e164 is not null and phone_rn > 1 then coalesce(raw_phone_bad, phone_e164)
      when phone_e164 is not null then null
      else coalesce(raw_phone_bad, raw_phone_dup) end as raw_phone,
    case
      when phone_e164 is not null and phone_rn > 1 then 'duplicate_phone'
      when phone_e164 is not null then null
      when raw_phone_bad is not null then phone_reason
      when raw_phone_dup is not null then 'duplicate_phone'
      else null end as phone_invalid_reason,
    full_name, sources,
    (coalesce(email_opt_in, false) and email_unsubscribed_at is null) as email_opt_in, email_unsubscribed_at,
    (coalesce(whatsapp_opt_in, false) and whatsapp_opted_out_at is null) as whatsapp_opt_in, whatsapp_opted_out_at,
    coalesce(is_internal_or_test, false) as is_internal_or_test,
    first_seen_at, last_seen_at
  from ranked
)
  select
    c.ckey as sync_key,
    (select p.user_id from public.profiles p where p.id = c.profile_id) as user_id,
    c.email,
    c.phone_e164,
    c.raw_phone,
    (c.phone_e164 is not null) as phone_valid,
    c.phone_invalid_reason,
    c.full_name,
    c.sources,
    c.email_opt_in,
    c.email_unsubscribed_at,
    c.whatsapp_opt_in,
    c.whatsapp_opted_out_at,
    c.is_internal_or_test,
    c.first_seen_at,
    c.last_seen_at
  from contacts c;

  -- 1) a guest contact that has since become an account: attach the account id
  --    (keeps the row id and any opt-outs recorded on it)
  with cand as (
    select distinct on (m.id) m.id, d.user_id
    from public.marketing_contacts m
    join _mc_desired d
      on d.user_id is not null
     and ((d.email is not null and lower(m.email) = d.email)
       or (d.phone_e164 is not null and m.phone_e164 = d.phone_e164))
    where m.user_id is null
      and not exists (select 1 from public.marketing_contacts m2 where m2.user_id = d.user_id)
    order by m.id, d.user_id
  )
  update public.marketing_contacts m
     set user_id = cand.user_id
    from cand
   where m.id = cand.id;

  -- 2) a guest row whose email/phone now belongs to an existing account row: fold opt-outs in, drop guest row
  with dup as (
    select g.id as guest_id, a.id as account_id
    from public.marketing_contacts g
    join public.marketing_contacts a
      on a.user_id is not null and a.id <> g.id
     and ((g.email is not null and lower(a.email) = lower(g.email))
       or (g.phone_e164 is not null and a.phone_e164 = g.phone_e164))
    where g.user_id is null
  ),
  fold as (
    update public.marketing_contacts a
       set email_unsubscribed_at = least(a.email_unsubscribed_at, g.email_unsubscribed_at),
           whatsapp_opted_out_at = least(a.whatsapp_opted_out_at, g.whatsapp_opted_out_at),
           email_opt_in = a.email_opt_in or g.email_opt_in,
           whatsapp_opt_in = a.whatsapp_opt_in or g.whatsapp_opt_in,
           sources = (select array_agg(distinct s order by s) from unnest(a.sources || g.sources) s)
      from dup join public.marketing_contacts g on g.id = dup.guest_id
     where a.id = dup.account_id
    returning a.id
  )
  delete from public.marketing_contacts g
   using dup
   where g.id = dup.guest_id;
  get diagnostics v_merged_guest_rows = row_count;

  -- 3) free unique keys that are about to move between rows (swap/transfer), without touching opt-outs
  update public.marketing_contacts m
     set email = null
   where m.email is not null
     and exists (
       select 1 from _mc_desired d
       where d.email = lower(m.email)
         and not (m.sync_key is not distinct from d.sync_key
                  or (d.user_id is not null and m.user_id = d.user_id)
                  or (d.user_id is null and m.user_id is null
                      and ((d.email is not null and lower(m.email) = d.email)
                        or (d.phone_e164 is not null and m.phone_e164 = d.phone_e164)))));

  update public.marketing_contacts m
     set phone_e164 = null, phone_valid = false
   where m.phone_e164 is not null
     and exists (
       select 1 from _mc_desired d
       where d.phone_e164 = m.phone_e164
         and not (m.sync_key is not distinct from d.sync_key
                  or (d.user_id is not null and m.user_id = d.user_id)
                  or (d.user_id is null and m.user_id is null
                      and ((d.email is not null and lower(m.email) = d.email)
                        or (d.phone_e164 is not null and m.phone_e164 = d.phone_e164)))));

  -- 4) update existing rows
  with matched as (
    select distinct on (m.id) m.id as mc_id, d.*
    from public.marketing_contacts m
    join _mc_desired d
      on m.sync_key = d.sync_key
      or (d.user_id is not null and m.user_id = d.user_id)
      or (d.user_id is null and m.user_id is null
          and ((d.email is not null and lower(m.email) = d.email)
            or (d.phone_e164 is not null and m.phone_e164 = d.phone_e164)))
    order by m.id, (d.user_id is not null and m.user_id = d.user_id) desc
  )
  update public.marketing_contacts m
     set sync_key              = x.sync_key,
         email                 = x.email,
         phone_e164            = x.phone_e164,
         raw_phone             = x.raw_phone,
         phone_valid           = x.phone_valid,
         phone_invalid_reason  = x.phone_invalid_reason,
         full_name             = coalesce(x.full_name, m.full_name),
         sources               = (select array_agg(distinct s order by s) from unnest(m.sources || x.sources) s),
         -- opt-outs are sticky: once set, a sync never clears them
         email_unsubscribed_at = least(m.email_unsubscribed_at, x.email_unsubscribed_at),
         whatsapp_opted_out_at = least(m.whatsapp_opted_out_at, x.whatsapp_opted_out_at),
         email_opt_in          = (m.email_opt_in or x.email_opt_in)
                                 and least(m.email_unsubscribed_at, x.email_unsubscribed_at) is null,
         whatsapp_opt_in       = (m.whatsapp_opt_in or x.whatsapp_opt_in)
                                 and least(m.whatsapp_opted_out_at, x.whatsapp_opted_out_at) is null,
         is_internal_or_test   = x.is_internal_or_test,
         first_seen_at         = least(m.first_seen_at, x.first_seen_at),
         last_seen_at          = greatest(m.last_seen_at, x.last_seen_at)
    from matched x
   where m.id = x.mc_id;
  get diagnostics v_updated = row_count;

  -- 5) insert new contacts
  insert into public.marketing_contacts (
    sync_key, user_id, email, phone_e164, raw_phone, phone_valid, phone_invalid_reason, full_name, sources,
    email_opt_in, email_unsubscribed_at, whatsapp_opt_in, whatsapp_opted_out_at,
    is_internal_or_test, first_seen_at, last_seen_at)
  select d.sync_key, d.user_id, d.email, d.phone_e164, d.raw_phone, d.phone_valid, d.phone_invalid_reason, d.full_name, d.sources,
         d.email_opt_in, d.email_unsubscribed_at, d.whatsapp_opt_in, d.whatsapp_opted_out_at,
         d.is_internal_or_test, d.first_seen_at, d.last_seen_at
  from _mc_desired d
  where not exists (
    select 1 from public.marketing_contacts m
    where m.sync_key = d.sync_key
       or (d.user_id is not null and m.user_id = d.user_id)
       or (d.email is not null and lower(m.email) = d.email)
       or (d.phone_e164 is not null and m.phone_e164 = d.phone_e164));
  get diagnostics v_inserted = row_count;

  select count(*) into v_total from public.marketing_contacts;

  return jsonb_build_object(
    'inserted', v_inserted,
    'updated', v_updated,
    'merged_guest_rows', v_merged_guest_rows,
    'desired', (select count(*) from _mc_desired),
    'total', v_total,
    'ran_at', now(),
    'duration_ms', round(extract(epoch from (clock_timestamp() - v_started)) * 1000)
  );
end;
$fn$;

revoke all on function public.sync_marketing_contacts() from public, anon;
grant execute on function public.sync_marketing_contacts() to authenticated, service_role;

revoke all on function public.mc_norm_email(text) from public, anon, authenticated;
revoke all on function public.mc_is_internal_email(text) from public, anon, authenticated;
revoke all on function public.mc_phone_digits(text) from public, anon, authenticated;
revoke all on function public.mc_norm_phone(text) from public, anon, authenticated;
revoke all on function public.mc_phone_reason(text) from public, anon, authenticated;
revoke all on function public.mc_clean_name(text) from public, anon, authenticated;
-- authenticated needs EXECUTE because the segments view runs as the caller (admin); helpers only normalize their input
grant execute on function public.mc_norm_email(text), public.mc_is_internal_email(text), public.mc_phone_digits(text),
  public.mc_norm_phone(text), public.mc_phone_reason(text), public.mc_clean_name(text) to service_role, authenticated;

-- ---------------------------------------------------------------------------
-- Segments view (security_invoker: caller's RLS on marketing_contacts applies,
-- so only admins can read it; service_role bypasses RLS)
-- ---------------------------------------------------------------------------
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
  end as best_channel
from base b;

revoke all on public.marketing_contact_segments from public, anon;
grant select on public.marketing_contact_segments to authenticated, service_role;

