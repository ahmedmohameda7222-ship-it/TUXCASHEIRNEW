-- Typed POS completion preserves existing tender and separates online settlement.
begin;
create or replace function private.tux_ops_assert_collection_admissible_v1(
 p_shop uuid,p_day uuid,p_order uuid,p_revision bigint,p_config integer
) returns public.orders language plpgsql set search_path=pg_catalog,public,private as $$
declare o public.orders%rowtype; version integer;
begin
 -- Serialize with existing catalog/settings publication. Ordinary day lock
 -- is already held by every caller; no concurrent change can pass unnoticed.
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
 select max(c.version) into version from public.operations_configuration_snapshots c where c.shop_id=p_shop;
 if p_config is null or p_config<=0 or version is distinct from p_config then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select * into o from public.orders where shop_id=p_shop and business_day_id=p_day and id=p_order for update;
 if o.id is null or o.operational_revision is distinct from p_revision then raise exception 'TUX_MULTIDEVICE_STALE_ORDER_REVISION';end if;
 if o.source='POS' then
  if o.status<>'ACTIVE' or o.order_type_behavior_snapshot not in ('TAKE_AWAY','DINE_IN') or o.snapshot_json ? 'onlinePaymentIntent' or o.snapshot_json ? 'onlinePaymentSettlement' or jsonb_typeof(o.snapshot_json->'payments') is distinct from 'array' or jsonb_array_length(o.snapshot_json->'payments') not between 1 and 2 or (select count(*) from public.payments where shop_id=p_shop and order_id=o.id)<>jsonb_array_length(o.snapshot_json->'payments') or (select sum(allocated_minor) from public.payments where shop_id=p_shop and order_id=o.id) is distinct from o.total_minor::numeric or exists(select 1 from jsonb_array_elements(o.snapshot_json->'payments') with ordinality x(part,part_index) left join public.payments pay on pay.shop_id=p_shop and pay.order_id=o.id and pay.part_index=x.part_index and pay.id::text=x.part->>'id' where pay.id is null or pay.payment_method_id::text is distinct from x.part#>>'{method,id}' or pay.allocated_minor::text is distinct from x.part->>'allocatedMinor' or pay.received_minor::text is distinct from x.part->>'receivedMinor' or pay.change_minor::text is distinct from x.part->>'changeMinor') then raise exception 'TUX_MULTIDEVICE_COLLECTION_INVALID';end if;
  return o;
 end if;
 if o.source<>'ONLINE' or o.order_type_behavior_snapshot<>'TAKE_AWAY' or o.status<>'ACTIVE'
 or o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is null
 or jsonb_typeof(o.snapshot_json->'onlinePaymentIntent') is distinct from 'object'
 or o.snapshot_json->'onlinePaymentSettlement' is not null
 or o.snapshot_json->'payments' is distinct from '[]'::jsonb
 or exists(select 1 from public.payments where shop_id=p_shop and order_id=o.id)
 then raise exception 'TUX_MULTIDEVICE_COLLECTION_INVALID';end if;
 return o;
end $$;

create or replace function private.tux_ops_materialize_done_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_envelope jsonb,p_digest text,p_plan jsonb
) returns text language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; c private.operations_multidevice_commands%rowtype;
 o public.orders%rowtype; v_command_id uuid; v_event_id uuid; seq bigint; result text; final_order jsonb:=p_envelope#>'{payload,order}';
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if jsonb_typeof(p_envelope) is distinct from 'object' or jsonb_typeof(p_plan) is distinct from 'object'
 or p_digest is null or p_digest!~'^[0-9a-f]{64}$'
 or p_envelope->>'writerProtocolVersion' is distinct from '1' or p_envelope->>'writerEpoch' is distinct from p_epoch::text
 or p_envelope->>'writerDeviceId' is distinct from p_device::text or p_envelope->>'shopId' is distinct from s::text
 or p_envelope->>'businessDayId' is distinct from p_day::text or p_envelope->>'eventType' is distinct from 'ORDER_MARKED_DONE'
 or p_envelope->>'aggregateType' is distinct from 'ORDER' or p_envelope#>>'{payload,eventType}' is distinct from 'ORDER_MARKED_DONE'
 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 begin
  v_command_id:=(p_envelope->>'secondaryCommandId')::uuid;v_event_id:=(p_envelope->>'eventId')::uuid;seq:=(p_envelope->>'writerSequence')::bigint;
 exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end;
 if v_command_id is null or v_event_id is null or seq is null or seq not between 1 and 1000000 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=v_command_id for update;
 if c.command_id is null or c.state not in ('CLAIMED','ACKNOWLEDGED') or c.command_kind<>'MARK_DONE' or c.expected_configuration_version is null
 or c.command_input is distinct from jsonb_build_object('orderId',p_envelope->>'aggregateId')
 or final_order->>'id' is distinct from c.command_input->>'orderId'
 or final_order->>'source' not in ('POS','ONLINE')
 or (final_order->>'source'='ONLINE' and (final_order#>>'{onlinePaymentSettlement,workerId}' is distinct from c.requester_worker_id::text or final_order#>>'{onlinePaymentSettlement,settledAt}' is distinct from p_envelope#>>'{payload,transition,at}'))
 or (final_order->>'source'='POS' and (final_order ? 'onlinePaymentSettlement' or final_order ? 'onlinePaymentIntent'))
 or p_envelope#>>'{payload,transition,workerId}' is distinct from c.requester_worker_id::text
 or p_envelope#>>'{payload,transition,revision}' is distinct from (c.expected_order_revision+1)::text
 or not exists(select 1 from private.operations_multidevice_presence pr where pr.id=c.requester_presence_id and pr.shop_id=s and pr.business_day_id=p_day and pr.device_id=c.requester_device_id and pr.worker_id=c.requester_worker_id and pr.proof_digest is not null and pr.credential_digest is not null)
 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 if c.state='ACKNOWLEDGED' then
  if c.receipt_ids is distinct from array[v_event_id] then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
  -- exact immutable replay remains possible after configuration changes.
 else
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  o:=private.tux_ops_assert_collection_admissible_v1(s,p_day,(c.command_input->>'orderId')::uuid,c.expected_order_revision,c.expected_configuration_version);
  if o.source is distinct from final_order->>'source' then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
  if o.source='POS' then
   if final_order->'payments' is distinct from o.snapshot_json->'payments' then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
  else perform private.tux_ops_assert_requested_tender_v1(s,c.expected_configuration_version,o.snapshot_json,final_order);end if;
 end if;
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_envelope,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,v_event_id);
 return private.tux_ops_protocol_ack_command_v1(p_auth,p_device,p_day,p_epoch,v_command_id,array[v_event_id]);
end $$;
create or replace function private.tux_ops_managed_pickups_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_after uuid default null) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; config integer; rows jsonb; next_cursor uuid; total integer;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p.shop_id::text,0));
 select max(version) into config from public.operations_configuration_snapshots where shop_id=p.shop_id;
 if config is null then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select count(*) into total from public.orders where shop_id=p.shop_id and business_day_id=p_day and status='ACTIVE';
 with page as (select o.id,o.operational_revision,o.total_minor,o.source,o.snapshot_json from public.orders o where o.shop_id=p.shop_id and o.business_day_id=p_day and o.status='ACTIVE' and ((o.source='ONLINE' and o.order_type_behavior_snapshot='TAKE_AWAY' and jsonb_typeof(o.snapshot_json->'onlinePaymentIntent')='object') or (o.source='POS' and o.order_type_behavior_snapshot in ('TAKE_AWAY','DINE_IN'))) and (p_after is null or o.id>p_after) order by o.id limit 101),
 limited as (select * from page order by id limit 100)
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'revision',o.operational_revision,'totalMinor',o.total_minor,'source',o.source,'posOrderNumber',case when o.source='POS' then coalesce(o.snapshot_json->'posOrderNumber',o.snapshot_json->'displayOrderNo') else null end,'onlineOrderNumber',(select 'ON-'||t.order_number::text from public.online_order_requests r join private.tux_online_order_public_tracking t on t.request_id=r.id and t.shop_id=r.shop_id where r.shop_id=p.shop_id and r.accepted_order_id=o.id),
 'readyForPickup',o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is not null,'eligible',case when o.source='POS' then o.snapshot_json->'onlinePaymentIntent' is null and o.snapshot_json->'onlinePaymentSettlement' is null and jsonb_typeof(o.snapshot_json->'payments')='array' and coalesce((select sum(allocated_minor) from public.payments pay where pay.shop_id=p.shop_id and pay.order_id=o.id)=o.total_minor,false) else o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is not null and o.snapshot_json->'onlinePaymentSettlement' is null and o.snapshot_json->'payments'='[]'::jsonb and not exists(select 1 from public.payments pay where pay.shop_id=p.shop_id and pay.order_id=o.id) end) order by o.id),'[]'::jsonb),
 case when (select count(*) from page)>100 then (select id from limited order by id desc limit 1) else null end
 into rows,next_cursor from limited o;
 return jsonb_build_object('businessDayId',p_day,'configurationVersion',config,'activeOrderCount',total,'orders',rows,'nextCursor',next_cursor);
end $$;
commit;
