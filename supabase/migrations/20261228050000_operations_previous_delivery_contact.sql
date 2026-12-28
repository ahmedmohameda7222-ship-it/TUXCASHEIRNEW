-- Exact phone lookup of completed POS delivery snapshots, not Menu profiles,
-- mutable CRM identity, online requests or customer account address records.
create index operations_previous_pos_delivery_phone_idx on public.orders(shop_id,normalized_phone_snapshot,created_at desc,id desc)
 where source='POS' and status='DONE' and order_type_behavior_snapshot='DELIVERY' and customer_contact_id is not null;
create table private.operations_delivery_lookup_rate (
 device_id uuid primary key references public.devices(id) on delete cascade,
 window_started_at timestamptz not null,
 count integer not null check(count>0)
);
alter table private.operations_delivery_lookup_rate enable row level security;
revoke all on private.operations_delivery_lookup_rate from public,anon,authenticated,service_role;
create function public.lookup_operations_previous_delivery_contact_v1(p_auth_user_id uuid,p_device_id uuid,p_shop_id uuid,p_worker_session_id uuid,p_worker_id uuid,p_business_day_id uuid,p_phone text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare stamp timestamptz:=clock_timestamp(); hits integer; matched record;
begin
 if p_phone is null or p_phone !~ '^01[0125][0-9]{8}$' then raise exception 'TUX_DELIVERY_LOOKUP_INVALID_PHONE' using errcode='22023';end if;
 -- Re-check device, worker, open day and active restaurant in one trusted SQL boundary.
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 join public.shops sh on sh.id=d.shop_id
 join public.worker_sessions ws on ws.shop_id=d.shop_id and ws.device_id=d.id
 join public.workers w on w.id=ws.worker_id and w.shop_id=ws.shop_id
 join public.business_days bd on bd.id=ws.business_day_id and bd.shop_id=ws.shop_id
 where d.id=p_device_id and d.auth_user_id=p_auth_user_id and d.shop_id=p_shop_id and d.active
 and m.active and m.role='OPERATIONS_DEVICE' and sh.active and sh.lifecycle_state='ACTIVE'
 and ws.id=p_worker_session_id and ws.worker_id=p_worker_id and ws.ended_at is null and w.active
 and bd.id=p_business_day_id and bd.status='OPEN' and not private.business_day_requires_recovery_v1(bd.started_at,stamp) for share of d,m,sh,ws,w,bd;
 if not found then raise exception 'TUX_DELIVERY_LOOKUP_WORKER_NOT_AUTHORIZED' using errcode='42501';end if;
 -- Bounded per-device enumeration resistance; never log a phone or address.
 insert into private.operations_delivery_lookup_rate(device_id,window_started_at,count) values(p_device_id,stamp,1)
 on conflict(device_id) do update set window_started_at=case when operations_delivery_lookup_rate.window_started_at<=stamp-interval '60 seconds' then stamp else operations_delivery_lookup_rate.window_started_at end,
 count=case when operations_delivery_lookup_rate.window_started_at<=stamp-interval '60 seconds' then 1 else least(operations_delivery_lookup_rate.count+1,61) end returning count into hits;
 if hits>60 then return jsonb_build_object('status','RATE_LIMITED');end if;
 -- More than one distinct name/address pair is ambiguous; never select the newest
 -- automatically or expose a list of private addresses based on phone alone.
 with matches as materialized (
 select o.id,o.customer_contact_id,o.customer_name_snapshot as name,o.address_snapshot as address,o.created_at
 from public.orders o where o.shop_id=p_shop_id and o.normalized_phone_snapshot=p_phone
 and o.source='POS' and o.status='DONE' and o.order_type_behavior_snapshot='DELIVERY' and o.customer_contact_id is not null
 and nullif(btrim(o.customer_name_snapshot),'') is not null and nullif(btrim(o.address_snapshot),'') is not null
 ), distinct_identities as (
 select distinct lower(btrim(name)),lower(btrim(address)) from matches limit 2
 ) select m.*,(select count(*) from distinct_identities) as identity_count into matched from matches m order by created_at desc,id desc limit 1;
 if not found or matched.identity_count<>1 then return jsonb_build_object('status','NO_MATCH');end if;
 return jsonb_build_object('status','MATCH','contact',jsonb_build_object('id',matched.customer_contact_id,'shopId',p_shop_id,'normalizedPhone',p_phone,'displayPhone',p_phone,'name',matched.name,'latestAddress',matched.address,'latestZoneId',null,'lastOrderAt',matched.created_at));
end $$;
revoke all on function public.lookup_operations_previous_delivery_contact_v1(uuid,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.lookup_operations_previous_delivery_contact_v1(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;
