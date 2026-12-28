-- Private managed-day discovery and bounded canonical pickup projection.
-- No public RPC or live activation. Ordinary V1 clients remain unchanged.
begin;
create function private.tux_ops_managed_discover_v1(p_auth uuid,p_device uuid) returns jsonb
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
 'startedAt',b.started_at,'requiresPreviousDayClose',private.business_day_requires_recovery_v1(b.started_at,clock_timestamp()),'sealId',seal);
end $$;
create function private.tux_ops_managed_pickups_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_after uuid default null) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; config integer; rows jsonb; next_cursor uuid; total integer;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p.shop_id::text,0));
 select max(version) into config from public.operations_configuration_snapshots where shop_id=p.shop_id;
 if config is null then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select count(*) into total from public.orders where shop_id=p.shop_id and business_day_id=p_day and status='ACTIVE';
 with page as (select o.id,o.operational_revision,o.total_minor,o.snapshot_json from public.orders o where o.shop_id=p.shop_id and o.business_day_id=p_day and o.status='ACTIVE' and o.source='ONLINE' and o.order_type_behavior_snapshot='TAKE_AWAY' and jsonb_typeof(o.snapshot_json->'onlinePaymentIntent')='object' and (p_after is null or o.id>p_after) order by o.id limit 101),
 limited as (select * from page order by id limit 100)
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'revision',o.operational_revision,'totalMinor',o.total_minor,'onlineOrderNumber',(select 'ON-'||t.order_number::text from public.online_order_requests r join private.tux_online_order_public_tracking t on t.request_id=r.id and t.shop_id=r.shop_id where r.shop_id=p.shop_id and r.accepted_order_id=o.id),
 'readyForPickup',o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is not null,'eligible',o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is not null and o.snapshot_json->'onlinePaymentSettlement' is null and o.snapshot_json->'payments'='[]'::jsonb and not exists(select 1 from public.payments pay where pay.shop_id=p.shop_id and pay.order_id=o.id)) order by o.id),'[]'::jsonb),
 case when (select count(*) from page)>100 then (select id from limited order by id desc limit 1) else null end
 into rows,next_cursor from limited o;
 return jsonb_build_object('businessDayId',p_day,'configurationVersion',config,'activeOrderCount',total,'orders',rows,'nextCursor',next_cursor);
end $$;
revoke all on function private.tux_ops_managed_discover_v1(uuid,uuid),private.tux_ops_managed_pickups_v1(uuid,uuid,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
commit;
