-- Primary writer identity is disclosed only to the authenticated enrolled primary behind the disabled capability gate.
begin;
create or replace function private.tux_ops_managed_discover_v1(p_auth uuid,p_device uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; b public.business_days%rowtype; w private.operations_multidevice_writer_epochs%rowtype; seal uuid;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'TUX_MULTIDEVICE_UNSUPPORTED_ISOLATION';end if;
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id join public.shops sh on sh.id=d.shop_id where d.id=p_device and d.shop_id=s and d.auth_user_id=p_auth and d.active and m.role='OPERATIONS_DEVICE' and m.active and sh.active and sh.lifecycle_state='ACTIVE' for share of d,m,sh;
 if not found then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 select * into b from public.business_days where shop_id=s and status='OPEN' for update;
 if b.id is null then return null;end if;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=b.id and retired_at is null for share;
 -- Not an implicit takeover of a legacy active day.
 if w.epoch is null then return null;end if;
 select seal_id into seal from private.operations_multidevice_close_requests where shop_id=s and business_day_id=b.id and epoch=w.epoch;
 return jsonb_build_object('shopId',s,'deviceId',p_device,'businessDayId',b.id,'epoch',w.epoch,'writerRole',case when w.writer_device_id=p_device then 'PRIMARY' else 'SECONDARY' end,
 'startedAt',b.started_at,'requiresPreviousDayClose',private.business_day_requires_recovery_v1(b.started_at,clock_timestamp()),'sealId',seal)||case when w.writer_device_id=p_device then jsonb_build_object('activationId',w.activation_id) else '{}'::jsonb end;
end $$;
commit;
