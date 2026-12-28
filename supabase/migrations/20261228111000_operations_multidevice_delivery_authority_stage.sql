-- Dormant exact typed managed online placement and delivery transition authority.
-- No public RPC, grant or route changes. Existing 080 modern protocol and 046
-- online tender/quote materializers remain authoritative; never bypass those.
begin;
create table private.operations_multidevice_local_delivery_receipts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 command_kind text not null check(command_kind in ('ACCEPT_ONLINE_ORDER','DISPATCH_DELIVERY','MARK_DONE','CANCEL_ORDER','RETURN_DELIVERY')),
 order_id uuid not null,event_id uuid not null unique,writer_sequence bigint not null,
 worker_id uuid not null,input_digest text not null check(input_digest~'^[0-9a-f]{64}$'),
 configuration_version integer not null check(configuration_version>0),expected_revision bigint,
 payload_digest text not null check(payload_digest~'^[0-9a-f]{64}$'),
 primary key(shop_id,business_day_id,epoch,command_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 unique(shop_id,business_day_id,order_id,expected_revision)
);
alter table private.operations_multidevice_local_delivery_receipts enable row level security;
revoke all on private.operations_multidevice_local_delivery_receipts from public,anon,authenticated,service_role;

create function private.tux_ops_assert_managed_online_claim_v1(p_shop uuid,p_device uuid,p_input jsonb,p_order jsonb,p_config int) returns void
language plpgsql set search_path=pg_catalog,public,private as $$
declare req public.online_order_requests%rowtype;res private.online_order_processing_reservations%rowtype;ref text; expected_items jsonb; actual_items jsonb;
begin
 if not private.tux_ops_gateway_keys_v1(p_input,array['requestId','processingOrderId']) then raise exception 'TUX_MANAGED_ONLINE_INPUT_INVALID';end if;
 select * into req from public.online_order_requests where shop_id=p_shop and id=(p_input->>'requestId')::uuid for update;
 select * into res from private.online_order_processing_reservations where shop_id=p_shop and request_id=req.id for update;
 select 'ON-'||order_number::text into ref from private.tux_online_order_public_tracking where shop_id=p_shop and request_id=req.id;
 if req.id is null or req.status not in ('PENDING','PROCESSING') or req.requested_total_minor is null or req.normalized_phone is null
 or coalesce(req.delivery_fallback_used,false) or coalesce(req.requested_shop_id,req.shop_id)<>p_shop
 or req.promotion_id is not null or coalesce(req.loyalty_points_to_redeem,0)<>0
 or res.processing_order_id is null or res.origin_device_id is distinct from p_device
 or res.processing_order_id::text is distinct from p_input->>'processingOrderId'
 or p_order->>'id' is distinct from res.processing_order_id::text or p_order->>'idempotencyKey' is distinct from req.id::text
 or p_order->>'source' is distinct from 'ONLINE' or p_order->>'status' is distinct from 'ACTIVE'
 or p_order#>>'{lifecycle,revision}' is distinct from '0' or p_order->>'onlineOrderNumber' is distinct from ref or ref is null
 or p_order->>'totalMinor' is distinct from req.requested_total_minor::text
 or p_order->>'itemsSubtotalMinor' is distinct from req.items_subtotal_minor::text
 or p_order->'onlinePaymentIntent' is distinct from jsonb_build_object('requestedTotalMinor',req.requested_total_minor,'paymentPreference',req.payment_preference,'paymentAllocations',req.payment_allocations)
 or p_order->'onlineCustomer' is distinct from jsonb_build_object('name',btrim(req.customer_name),'normalizedPhone',req.normalized_phone)
 or p_order->'payments' is distinct from '[]'::jsonb or p_order ? 'onlinePaymentSettlement'
 or p_order#>>'{checkoutSnapshot,configurationVersion}' is distinct from p_config::text
 or (req.fulfillment_preference='DELIVERY' and (
 p_order#>>'{fulfillment,behavior}' is distinct from 'DELIVERY'
 or p_order#>>'{fulfillment,delivery,zoneId}' is distinct from req.delivery_zone_id::text
 or p_order#>>'{fulfillment,delivery,zoneLabel}' is distinct from req.delivery_zone_name
 or p_order#>>'{fulfillment,delivery,address}' is distinct from btrim(req.delivery_address)
 or p_order#>>'{fulfillment,delivery,finalFeeMinor}' is distinct from req.delivery_fee_minor::text
 or p_order#>>'{fulfillment,delivery,configuredFeeMinor}' is distinct from req.delivery_fee_minor::text
 or p_order#>>'{fulfillment,delivery,normalizedPhone}' is distinct from req.normalized_phone))
 or (req.fulfillment_preference='PICKUP' and (p_order#>>'{fulfillment,behavior}' is distinct from 'TAKE_AWAY' or p_order#>'{fulfillment,delivery}' is distinct from 'null'::jsonb))
 then raise exception 'TUX_MANAGED_ONLINE_CLAIM_MISMATCH';end if;
 select coalesce(jsonb_agg(jsonb_build_object('productId',i->'productId','productName',i->'productName','unitPriceMinor',i->'unitPriceMinor','quantity',i->'quantity','modifiers',i->'modifiers','comboBeverages',case when i->'comboBeverage' is null or i->'comboBeverage'='null'::jsonb then '[]'::jsonb else (select jsonb_agg(case when g>0 then i->'comboBeverage' else null end) from generate_series(1,(i->>'quantity')::int) g) end,'itemNote',i->'note') order by ord),'[]'::jsonb)
 into expected_items from jsonb_array_elements(req.trusted_items) with ordinality x(i,ord);
 select coalesce(jsonb_agg(i-'id' order by ord),'[]'::jsonb) into actual_items from jsonb_array_elements(p_order->'items') with ordinality x(i,ord);
 if expected_items is distinct from actual_items or p_order->>'orderNote' is distinct from req.order_note then raise exception 'TUX_MANAGED_ONLINE_ITEM_MISMATCH';end if;
 -- Existing canonical online-request order and tender validation runs again
 -- during actual ingestion, including content/stock/quote authority.
end $$;

create function private.tux_ops_assert_managed_delivery_transition_v1(p_shop uuid,p_day uuid,p_kind text,p_input jsonb,p_revision bigint,p_config int,p_payload jsonb,p_actor uuid) returns void
language plpgsql set search_path=pg_catalog,public,private as $$
declare o public.orders%rowtype;old jsonb;n jsonb:=p_payload->'order';t jsonb:=p_payload->'transition';expected_event text;expected_status text;reason jsonb;reason_row jsonb;family text;note text;reason_key text;life jsonb;old_life jsonb;expected_life jsonb;
begin
 expected_event:=case p_kind when 'DISPATCH_DELIVERY' then 'ORDER_DISPATCHED' when 'MARK_DONE' then 'ORDER_MARKED_DONE' when 'CANCEL_ORDER' then 'ORDER_CANCELLED' when 'RETURN_DELIVERY' then 'DELIVERY_RETURNED' end;
 expected_status:=case p_kind when 'DISPATCH_DELIVERY' then 'ACTIVE' when 'MARK_DONE' then 'DONE' when 'CANCEL_ORDER' then 'CANCELLED' when 'RETURN_DELIVERY' then 'RETURNED' end;
 if expected_event is null or p_revision is null or p_revision<0 or p_revision>=9007199254740991
 or not private.tux_ops_gateway_keys_v1(p_input,case when p_kind='CANCEL_ORDER' then array['orderId','reasonCodeId','foodPrepared','note'] when p_kind='RETURN_DELIVERY' then array['orderId','reasonCodeId','note'] else array['orderId'] end)
 then raise exception 'TUX_MANAGED_DELIVERY_INPUT_INVALID';end if;
 select * into o from public.orders where shop_id=p_shop and business_day_id=p_day and id=(p_input->>'orderId')::uuid for update;
 old:=o.snapshot_json;life:=n->'lifecycle';old_life:=old->'lifecycle';
 if o.id is null or o.source<>'ONLINE' or o.order_type_behavior_snapshot<>'DELIVERY' or jsonb_typeof(old->'onlinePaymentIntent') is distinct from 'object'
 or o.operational_revision is distinct from p_revision or n->>'id' is distinct from o.id::text
 or n-'status'-'lifecycle'-'payments'-'onlinePaymentSettlement' is distinct from old-'status'-'lifecycle'-'payments'-'onlinePaymentSettlement'
 or n->>'status' is distinct from expected_status or life->>'revision' is distinct from (p_revision+1)::text
 or t->>'workerId' is distinct from p_actor::text or t->>'eventType' is distinct from expected_event
 or t->>'revision' is distinct from (p_revision+1)::text or t->>'fromStatus' is distinct from o.status
 or t->>'toStatus' is distinct from expected_status or t->>'at' is null
 then raise exception 'TUX_MANAGED_DELIVERY_STALE_OR_IMMUTABLE';end if;
 if p_kind='DISPATCH_DELIVERY' then
  if o.status<>'ACTIVE' or old_life->>'dispatchedAt' is not null or old ? 'onlinePaymentSettlement' or old->'payments' is distinct from '[]'::jsonb
  or p_payload->'inventoryMovements' is distinct from '[]'::jsonb then raise exception 'TUX_MANAGED_DELIVERY_TRANSITION_INVALID';end if;
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,'dispatchedAt',t->>'at');
 elsif p_kind='MARK_DONE' then
  if o.status<>'ACTIVE' or old_life->>'dispatchedAt' is null or old ? 'onlinePaymentSettlement' or old->'payments' is distinct from '[]'::jsonb
  or exists(select 1 from public.payments where shop_id=p_shop and order_id=o.id)
  or n#>>'{onlinePaymentSettlement,workerId}' is distinct from p_actor::text
  or n#>>'{onlinePaymentSettlement,settledAt}' is distinct from t->>'at'
  then raise exception 'TUX_MANAGED_DELIVERY_TRANSITION_INVALID';end if;
  perform private.tux_ops_assert_requested_tender_v1(p_shop,p_config,old,n);
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,'doneAt',t->>'at');
 else
  family:=case when p_kind='CANCEL_ORDER' then 'CANCELLATION' else 'REFUND_RETURN' end;
  reason_key:=case when p_kind='CANCEL_ORDER' then 'cancellation' else 'returned' end;
  note:=p_input->>'note';reason:=life->reason_key;
  if (note is not null and (jsonb_typeof(p_input->'note') is distinct from 'string' or length(note)>240 or btrim(note)<>note or note~'[[:cntrl:]<>]'))
  or (p_kind='CANCEL_ORDER' and (o.status<>'ACTIVE' or old_life->>'dispatchedAt' is not null or jsonb_typeof(p_input->'foodPrepared') is distinct from 'boolean'
  or reason->>'foodPrepared' is distinct from p_input->>'foodPrepared' or reason->>'stockRestored' is distinct from (not(p_input->>'foodPrepared')::boolean)::text))
  or (p_kind='RETURN_DELIVERY' and not(o.status='DONE' or (o.status='ACTIVE' and old_life->>'dispatchedAt' is not null)))
  then raise exception 'TUX_MANAGED_DELIVERY_TRANSITION_INVALID';end if;
  select r into reason_row from public.operations_configuration_snapshots cs cross join lateral jsonb_array_elements(coalesce(cs.bundle_json#>'{snapshot,reasonCodes}','[]'::jsonb)) r
   where cs.shop_id=p_shop and cs.version=p_config and r->>'id'=p_input->>'reasonCodeId' and r->>'family'=family and r->>'active'='true';
  if reason_row is null or reason->'reasonCode' is distinct from jsonb_build_object('id',reason_row->'id','key',reason_row->'key','family',reason_row->'family','label',reason_row->'label','version',reason_row->'version','scope',reason_row->'scope')
  or reason->>'reason' is distinct from reason_row->>'label' or t->>'reason' is distinct from reason_row->>'label'
  or reason->>'workerId' is distinct from p_actor::text or reason->>'workerName' is distinct from t->>'workerName'
  or reason->>'at' is distinct from t->>'at' or coalesce(reason->>'note','') is distinct from coalesce(note,'')
  then raise exception 'TUX_MANAGED_DELIVERY_REASON_MISMATCH';end if;
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,reason_key,reason);
  if p_kind='CANCEL_ORDER' then expected_life:=expected_life||jsonb_build_object('doneAt',null);end if;
  if p_kind='RETURN_DELIVERY' and (p_payload#>>'{deliveryFailedExpense,orderId}' is distinct from o.id::text or p_payload#>>'{deliveryFailedExpense,kind}' is distinct from 'DELIVERY_FAILED' or p_payload#>>'{deliveryFailedExpense,createdByWorkerId}' is distinct from p_actor::text or p_payload#>>'{deliveryFailedExpense,note}' is distinct from reason_row->>'label') then raise exception 'TUX_MANAGED_DELIVERY_TRANSITION_INVALID';end if;
 end if;
 if life is distinct from expected_life
 or (p_kind<>'MARK_DONE' and (n->'payments' is distinct from old->'payments' or n->'onlinePaymentSettlement' is distinct from old->'onlinePaymentSettlement'))
 or (p_kind<>'RETURN_DELIVERY' and p_payload->'deliveryFailedExpense' is distinct from 'null'::jsonb)
 then raise exception 'TUX_MANAGED_DELIVERY_TRANSITION_INVALID';end if;
end $$;

create function private.tux_ops_materialize_managed_delivery_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_kind text,p_input jsonb,p_config int,p_revision bigint,p_env jsonb,p_digest text,p_plan jsonb
) returns text language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;c private.operations_multidevice_commands%rowtype;r private.operations_multidevice_local_delivery_receipts%rowtype;n jsonb:=p_env#>'{payload,order}';ev uuid;seq bigint;actor uuid;oid uuid;event_name text;h text;secondary boolean;replay boolean:=false;current_config int;prior text;result text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 event_name:=case p_kind when 'ACCEPT_ONLINE_ORDER' then 'ORDER_PLACED' when 'DISPATCH_DELIVERY' then 'ORDER_DISPATCHED' when 'MARK_DONE' then 'ORDER_MARKED_DONE' when 'CANCEL_ORDER' then 'ORDER_CANCELLED' when 'RETURN_DELIVERY' then 'DELIVERY_RETURNED' end;
 if p_command is null or p_config is null or p_config<1 or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or event_name is null
 or (p_kind='ACCEPT_ONLINE_ORDER' and p_revision is not null) or (p_kind<>'ACCEPT_ONLINE_ORDER' and (p_revision is null or p_revision<0))
 or p_env->>'writerProtocolVersion' is distinct from '1' or p_env->>'writerEpoch' is distinct from p_epoch::text
 or p_env->>'writerDeviceId' is distinct from p_device::text or p_env->>'shopId' is distinct from s::text or p_env->>'businessDayId' is distinct from p_day::text
 or p_env->>'eventType' is distinct from event_name or p_env->>'aggregateType' is distinct from 'ORDER' or p_env#>>'{payload,eventType}' is distinct from event_name
 or n->>'id' is distinct from p_env->>'aggregateId' or n->>'shopId' is distinct from s::text or n->>'businessDayId' is distinct from p_day::text
 then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_INVALID';end if;
 ev:=(p_env->>'eventId')::uuid;seq:=(p_env->>'writerSequence')::bigint;oid:=(n->>'id')::uuid;
 actor:=(case when p_kind='ACCEPT_ONLINE_ORDER' then n->>'operatorWorkerId' else p_env#>>'{payload,transition,workerId}' end)::uuid;
 if ev is null or seq is null or seq not between 1 and 1000000 or actor is null or oid is null then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_INVALID';end if;
 secondary:=p_env ? 'secondaryCommandId';
 h:=encode(sha256(convert_to(jsonb_build_object('kind',p_kind,'input',p_input,'config',p_config,'revision',p_revision,'worker',actor)::text,'UTF8')),'hex');
 if secondary then
  if p_env->>'secondaryCommandId' is distinct from p_command::text then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_INVALID';end if;
  select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command for update;
  if c.command_id is null or c.state not in ('CLAIMED','ACKNOWLEDGED') or c.command_kind<>p_kind or c.command_input is distinct from p_input or c.expected_order_revision is distinct from p_revision or c.expected_configuration_version is distinct from p_config or c.requester_worker_id is distinct from actor
   or not exists(select 1 from private.operations_multidevice_presence pr where pr.id=c.requester_presence_id and pr.shop_id=s and pr.business_day_id=p_day and pr.device_id=c.requester_device_id and pr.worker_id=actor and pr.proof_digest is not null and pr.credential_digest is not null)
   then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_INVALID';end if;
  replay:=c.state='ACKNOWLEDGED';
  if replay and c.receipt_ids is distinct from array[ev] then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_INVALID';end if;
 else
  select * into r from private.operations_multidevice_local_delivery_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
  replay:=r.command_id is not null;
  if replay and (r.event_id<>ev or r.writer_sequence<>seq or r.order_id<>oid or r.input_digest<>h or r.payload_digest<>p_digest) then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_CONFLICT';end if;
  if not replay and not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=actor) then raise exception 'TUX_MULTIDEVICE_WORKER_NOT_AUTHORIZED';end if;
 end if;
 if not replay then
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if (select count(*) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 then raise exception 'TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED';end if;
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||s::text,0));
  select max(version) into current_config from public.operations_configuration_snapshots where shop_id=s;
  if current_config is distinct from p_config then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
  if p_kind='ACCEPT_ONLINE_ORDER' then
   if p_env#>>'{payload,configurationVersion}' is distinct from p_config::text then raise exception 'TUX_MANAGED_ONLINE_CLAIM_MISMATCH';end if;
   perform private.tux_ops_assert_managed_online_claim_v1(s,p_device,p_input,n,p_config);
  else
   perform private.tux_ops_assert_managed_delivery_transition_v1(s,p_day,p_kind,p_input,p_revision,p_config,p_env->'payload',actor);
  end if;
 end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');
 perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_env,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MANAGED_DELIVERY_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,ev);
 if secondary then result:=private.tux_ops_protocol_ack_command_v1(p_auth,p_device,p_day,p_epoch,p_command,array[ev]);
 elsif not replay then
  insert into private.operations_multidevice_local_delivery_receipts(shop_id,business_day_id,epoch,command_id,command_kind,order_id,event_id,writer_sequence,worker_id,input_digest,configuration_version,expected_revision,payload_digest)
  values(s,p_day,p_epoch,p_command,p_kind,oid,ev,seq,actor,h,p_config,p_revision,p_digest);
 end if;
 perform set_config('tux.managed_receipt_context',prior,true);
 return 'ACKNOWLEDGED';
exception when others then perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);raise;
end $$;
revoke all on function private.tux_ops_assert_managed_online_claim_v1(uuid,uuid,jsonb,jsonb,int),
 private.tux_ops_assert_managed_delivery_transition_v1(uuid,uuid,text,jsonb,bigint,int,jsonb,uuid),
 private.tux_ops_materialize_managed_delivery_v1(uuid,uuid,uuid,bigint,uuid,text,jsonb,int,bigint,jsonb,text,jsonb) from public,anon,authenticated,service_role;
commit;
