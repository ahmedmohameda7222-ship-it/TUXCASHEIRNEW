-- Private scoped minimal collection projection for authenticated secondary.
-- No public grant, contact data, raw config, payment edits or local fallback.
begin;
create function private.tux_ops_presence_read_collection_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_order uuid
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; o public.orders%rowtype; config integer; intent jsonb; eligible boolean;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p.shop_id::text,0));
 select max(version) into config from public.operations_configuration_snapshots where shop_id=p.shop_id;
 if config is null then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select * into o from public.orders where shop_id=p.shop_id and business_day_id=p_day and id=p_order
 and source='ONLINE' and order_type_behavior_snapshot='TAKE_AWAY' for share;
 intent:=o.snapshot_json->'onlinePaymentIntent';
 if o.id is null or jsonb_typeof(intent) is distinct from 'object' then raise exception 'TUX_MULTIDEVICE_ORDER_NOT_FOUND';end if;
 eligible:=o.status='ACTIVE' and o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is not null
 and o.snapshot_json->'onlinePaymentSettlement' is null and o.snapshot_json->'payments'='[]'::jsonb
 and not exists(select 1 from public.payments where shop_id=p.shop_id and order_id=o.id);
 return jsonb_build_object('id',o.id,'status',o.status,'revision',o.operational_revision,'configurationVersion',config,'eligible',coalesce(eligible,false),
 'requestedTotalMinor',intent->'requestedTotalMinor','paymentPreference',intent->'paymentPreference','paymentAllocations',intent->'paymentAllocations');
end $$;
revoke all on function private.tux_ops_presence_read_collection_v1(uuid,uuid,uuid,uuid,text,uuid)
 from public,anon,authenticated,service_role;
commit;
