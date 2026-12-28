-- Menu customer accounts. This migration adds a separate customer identity;
-- no matching or backfilling by phone/name/email and no privileged memberships.
-- Never activate public Auth signup before outsider-security and SMTP verification.
create table public.menu_customer_profiles (
 user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
 name text not null check(length(btrim(name)) between 1 and 100),
 contact_number text not null check(contact_number ~ '^01[0125][0-9]{8}$'),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.menu_customer_profiles enable row level security;
revoke all on public.menu_customer_profiles from public,anon,authenticated,service_role;
grant select(user_id,name,contact_number,created_at,updated_at), insert(name,contact_number), update(name,contact_number)
 on public.menu_customer_profiles to authenticated;
grant select(user_id) on public.menu_customer_profiles to service_role;

-- Read authoritative Auth confirmation, not editable user metadata or a JWT
-- property supplied by a caller. PL/pgSQL defers this check until invocation
-- for migration-chain smoke harnesses with a minimal auth.users stub.
create function private.menu_customer_has_verified_email_v1() returns boolean
language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
begin
 return exists(select 1 from auth.users u where u.id=auth.uid()
  and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null);
end $$;
revoke all on function private.menu_customer_has_verified_email_v1() from public,anon,authenticated,service_role;
grant execute on function private.menu_customer_has_verified_email_v1() to authenticated;
create policy menu_customer_read_self on public.menu_customer_profiles
 for select to authenticated using(user_id=(select auth.uid()) and (select private.menu_customer_has_verified_email_v1()));
create policy menu_customer_insert_self on public.menu_customer_profiles
 for insert to authenticated with check(user_id=(select auth.uid()) and (select private.menu_customer_has_verified_email_v1()));
create policy menu_customer_update_self on public.menu_customer_profiles
 for update to authenticated using(user_id=(select auth.uid()) and (select private.menu_customer_has_verified_email_v1()))
 with check(user_id=(select auth.uid()) and (select private.menu_customer_has_verified_email_v1()));

create function private.touch_menu_customer_profile_v1() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin new.updated_at=now();return new;end $$;
revoke all on function private.touch_menu_customer_profile_v1() from public,anon,authenticated,service_role;
create trigger menu_profile_touch before update on public.menu_customer_profiles
 for each row execute function private.touch_menu_customer_profile_v1();

-- A nullable immutable subject is intentionally not an FK: deleting an
-- Auth account must not rewrite preserved canonical order/audit history.
alter table public.online_order_requests add column customer_auth_user_id uuid null;
create index menu_auth_history_idx on public.online_order_requests(customer_auth_user_id,created_at desc,id desc)
 where customer_auth_user_id is not null;
revoke all on public.online_order_requests from public,anon,authenticated;

create function private.guard_menu_order_owner_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if tg_op='UPDATE' then
  if new.customer_auth_user_id is distinct from old.customer_auth_user_id then
   raise exception 'TUX_MENU_ORDER_OWNER_IMMUTABLE';
  end if;
 elsif new.customer_auth_user_id is not null then
  -- Trusted intake authenticated the access token; the SQL boundary also
  -- refuses missing/unconfirmed identities or incomplete profiles. Lock rows
  -- so a concurrent delete/identity change cannot race order insertion.
  perform 1 from auth.users u join public.menu_customer_profiles p on p.user_id=u.id
   where u.id=new.customer_auth_user_id and u.email_confirmed_at is not null
   and nullif(btrim(u.email),'') is not null for share of u,p;
  if not found then raise exception 'TUX_MENU_ORDER_OWNER_NOT_VERIFIED';end if;
 end if;
 return new;
end $$;
revoke all on function private.guard_menu_order_owner_v1() from public,anon,authenticated,service_role;
create trigger menu_order_owner_insert before insert on public.online_order_requests
 for each row execute function private.guard_menu_order_owner_v1();
create trigger menu_order_owner_immutable before update of customer_auth_user_id on public.online_order_requests
 for each row execute function private.guard_menu_order_owner_v1();

-- Idempotency receipts (including unguessable tracking capability) bind to
-- the immutable subject as well as shop and request fingerprint.
create function public.read_tux_online_order_receipt_v2(
 p_request_id uuid,p_requested_shop_id uuid,p_idempotency_key uuid,p_request_sha256 text,p_customer_auth_user_id uuid
) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('orderNumber','ON-'||t.order_number::text,'trackingToken',t.tracking_token)
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id
 where r.id=p_request_id and t.shop_id=p_requested_shop_id and r.idempotency_key=p_idempotency_key
 and r.request_sha256=p_request_sha256 and p_request_sha256 ~ '^[0-9a-f]{64}$'
 and r.customer_auth_user_id is not distinct from p_customer_auth_user_id
$$;
revoke all on function public.read_tux_online_order_receipt_v2(uuid,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_online_order_receipt_v2(uuid,uuid,uuid,text,uuid) to service_role;

-- Preserve old guest-only callers during rolling release without allowing
-- the legacy receipt function to reveal authenticated orders.
create or replace function public.read_tux_online_order_receipt_v1(
 p_request_id uuid,p_requested_shop_id uuid,p_idempotency_key uuid,p_request_sha256 text
) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select public.read_tux_online_order_receipt_v2(p_request_id,p_requested_shop_id,p_idempotency_key,p_request_sha256,null::uuid)
$$;
revoke all on function public.read_tux_online_order_receipt_v1(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_online_order_receipt_v1(uuid,uuid,uuid,text) to service_role;

-- Customer history is a bounded, owner-filtered, safe projection. No
-- phone/email/staff/order notes, idempotency key or tracking token. Display
-- subtotal only as an estimate; payment and ledger totals are not inferred.
create function public.read_tux_menu_customer_history_v1(
 p_before_created_at timestamptz default null,p_before_id uuid default null,p_limit integer default 20
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_owner uuid:=auth.uid(); v_limit integer:=coalesce(p_limit,20); v_result jsonb;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1()
  or not exists(select 1 from public.menu_customer_profiles where user_id=v_owner) then
  raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';
 end if;
 if (p_before_created_at is null)<>(p_before_id is null) or v_limit<1 or v_limit>50 then
  raise exception 'TUX_MENU_HISTORY_INVALID_CURSOR' using errcode='22023';
 end if;
 with selected as materialized (
  select r.id,r.created_at,r.items_subtotal_minor,r.trusted_items
  from public.online_order_requests r
  where r.customer_auth_user_id=v_owner and (p_before_created_at is null or (r.created_at,r.id)<(p_before_created_at,p_before_id))
  order by r.created_at desc,r.id desc limit (v_limit+1)
 ), numbered as (
  select s.*,row_number() over(order by s.created_at desc,s.id desc) as rn from selected s
 ), projected as (
  select n.id,n.created_at,n.rn,
   coalesce(private.read_tux_online_order_public_status_v1(n.id),'{}'::jsonb) ||
   jsonb_build_object('createdAt',n.created_at,'estimatedItemsSubtotalMinor',n.items_subtotal_minor,
    'items',coalesce((select jsonb_agg(jsonb_build_object('productName',i->>'productName','quantity',i->'quantity'))
     from jsonb_array_elements(n.trusted_items) i
     where jsonb_typeof(i->'productName')='string' and jsonb_typeof(i->'quantity')='number'),'[]'::jsonb)) as summary
  from numbered n where n.rn<=v_limit
 )
 select jsonb_build_object('schemaVersion',1,'orders',
  coalesce((select jsonb_agg(summary order by created_at desc,id desc) from projected),'[]'::jsonb),
  'nextCursor',case when (select count(*) from selected)>v_limit then
   (select jsonb_build_object('createdAt',created_at,'requestId',id) from projected where rn=v_limit) else null end)
 into v_result;
 return v_result;
end $$;
revoke all on function public.read_tux_menu_customer_history_v1(timestamptz,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_menu_customer_history_v1(timestamptz,uuid,integer) to authenticated;
