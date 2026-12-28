-- Local offline POS Done drains exact predecessor and never settles tender twice.
begin;
create table private.operations_multidevice_local_done_receipts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 order_id uuid not null,event_id uuid not null unique,writer_sequence bigint not null,configuration_version integer not null,expected_revision bigint not null,
 payload_digest text not null check(payload_digest~'^[0-9a-f]{64}$'),
 primary key(shop_id,business_day_id,epoch,command_id),unique(shop_id,business_day_id,order_id,expected_revision),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_local_done_receipts enable row level security;
revoke all on private.operations_multidevice_local_done_receipts from public,anon,authenticated,service_role;
create function private.tux_ops_materialize_local_done_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_order uuid,p_config integer,p_revision bigint,p_env jsonb,p_digest text,p_plan jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_local_done_receipts%rowtype;o public.orders%rowtype;final_order jsonb:=p_env#>'{payload,order}';ev uuid;seq bigint;actor uuid;current_config int;prior text;result text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_command is null or p_order is null or p_config is null or p_config<1 or p_revision is null or p_revision<0 or p_revision>=9007199254740991 or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or p_env ? 'secondaryCommandId' or p_env->>'writerProtocolVersion' is distinct from '1' or p_env->>'writerEpoch' is distinct from p_epoch::text or p_env->>'writerDeviceId' is distinct from p_device::text or p_env->>'shopId' is distinct from s::text or p_env->>'businessDayId' is distinct from p_day::text or p_env->>'eventType' is distinct from 'ORDER_MARKED_DONE' or p_env->>'aggregateType' is distinct from 'ORDER' or p_env#>>'{payload,eventType}' is distinct from 'ORDER_MARKED_DONE' or p_env->>'aggregateId' is distinct from p_order::text or final_order->>'id' is distinct from p_order::text or final_order->>'source' is distinct from 'POS' or final_order ? 'onlinePaymentIntent' or final_order ? 'onlinePaymentSettlement' or final_order->>'status' is distinct from 'DONE' or p_env#>>'{payload,transition,revision}' is distinct from (p_revision+1)::text then raise exception 'TUX_MULTIDEVICE_LOCAL_DONE_INVALID';end if;
 ev:=(p_env->>'eventId')::uuid;seq:=(p_env->>'writerSequence')::bigint;actor:=(p_env#>>'{payload,transition,workerId}')::uuid;
 if ev is null or seq is null or seq not between 1 and 1000000 or actor is null then raise exception 'TUX_MULTIDEVICE_LOCAL_DONE_INVALID';end if;
 perform private.tux_ops_local_pos_config_v1(p_auth,p_device,p_day,p_epoch,p_config);
 select * into r from private.operations_multidevice_local_done_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.event_id<>ev or r.writer_sequence<>seq or r.order_id<>p_order or r.configuration_version<>p_config or r.expected_revision<>p_revision or r.payload_digest<>p_digest then raise exception 'TUX_MULTIDEVICE_LOCAL_DONE_CONFLICT';end if;
 else
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if exists(select 1 from private.operations_multidevice_local_pos_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) then raise exception 'TUX_MULTIDEVICE_LOCAL_DONE_CONFLICT';end if;
  if (select count(*) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 or (select coalesce(max(writer_sequence),0) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 then raise exception 'TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED';end if;
  if not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=actor) then raise exception 'TUX_MULTIDEVICE_WORKER_NOT_AUTHORIZED';end if;
  -- Paid POS does not create payment parts. Validate canonical current order
  -- and independently require the exact historical configuration above.
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||s::text,0));
  select max(version) into current_config from public.operations_configuration_snapshots where shop_id=s;
  o:=private.tux_ops_assert_collection_admissible_v1(s,p_day,p_order,p_revision,current_config);
  if o.source<>'POS' or final_order->'payments' is distinct from o.snapshot_json->'payments' then raise exception 'TUX_MULTIDEVICE_TENDER_MISMATCH';end if;
 end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');
 perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_env,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,ev);
 if r.command_id is null then insert into private.operations_multidevice_local_done_receipts(shop_id,business_day_id,epoch,command_id,order_id,event_id,writer_sequence,configuration_version,expected_revision,payload_digest) values(s,p_day,p_epoch,p_command,p_order,ev,seq,p_config,p_revision,p_digest);end if;
 perform set_config('tux.managed_receipt_context',prior,true);return 'ACKNOWLEDGED';
exception when others then perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);raise;
end $$;
revoke all on function private.tux_ops_materialize_local_done_v1(uuid,uuid,uuid,bigint,uuid,uuid,int,bigint,jsonb,text,jsonb) from public,anon,authenticated,service_role;
create or replace function private.tux_ops_materialize_local_pos_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_draft jsonb,p_projection jsonb,p_env jsonb,p_digest text,p_plan jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_local_pos_receipts%rowtype;o jsonb:=p_env#>'{payload,order}';ev uuid;seq bigint;config int;local_draft_id uuid;actor uuid;h text;expected_internal bigint;expected_pos bigint;actual jsonb;prior text;result text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_command is null or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or p_env ? 'secondaryCommandId' or p_env->>'writerProtocolVersion' is distinct from '1' or p_env->>'writerEpoch' is distinct from p_epoch::text or p_env->>'writerDeviceId' is distinct from p_device::text or p_env->>'shopId' is distinct from s::text or p_env->>'businessDayId' is distinct from p_day::text or p_env->>'eventType' is distinct from 'ORDER_PLACED' or p_env->>'aggregateType' is distinct from 'ORDER' or p_env#>>'{payload,eventType}' is distinct from 'ORDER_PLACED' or jsonb_typeof(p_draft) is distinct from 'object' or jsonb_typeof(p_projection) is distinct from 'object' or p_draft->>'shopId' is distinct from s::text or p_draft->>'businessDayId' is distinct from p_day::text then raise exception 'TUX_MULTIDEVICE_LOCAL_POS_INVALID';end if;
 ev:=(p_env->>'eventId')::uuid;seq:=(p_env->>'writerSequence')::bigint;config:=(p_env#>>'{payload,configurationVersion}')::int;local_draft_id:=(p_draft->>'checkoutIntentKey')::uuid;actor:=(o->>'operatorWorkerId')::uuid;
 if ev is null or seq is null or seq not between 1 and 1000000 or config is null or config<1 or local_draft_id is null or actor is null or o->>'id' is distinct from p_env->>'aggregateId' or o->>'idempotencyKey' is distinct from local_draft_id::text or o->>'shopId' is distinct from s::text or o->>'businessDayId' is distinct from p_day::text or o->>'source' is distinct from 'POS' or o->>'status' is distinct from 'ACTIVE' or o#>>'{lifecycle,revision}' is distinct from '0' or o ? 'onlinePaymentIntent' or o ? 'onlineOrderNumber' or p_projection->>'source' is distinct from 'POS' or p_projection->>'status' is distinct from 'ACTIVE' or not coalesce(p_projection#>>'{fulfillment,behavior}' in ('TAKE_AWAY','DINE_IN'),false) or p_projection->>'idempotencyKey' is distinct from local_draft_id::text or p_projection#>>'{checkoutSnapshot,configurationVersion}' is distinct from config::text then raise exception 'TUX_MULTIDEVICE_LOCAL_POS_INVALID';end if;
 perform private.tux_ops_local_pos_config_v1(p_auth,p_device,p_day,p_epoch,config);
 h:=encode(sha256(convert_to(jsonb_build_object('draft',p_draft,'projection',p_projection)::text,'UTF8')),'hex');
 select * into r from private.operations_multidevice_local_pos_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.event_id<>ev or r.writer_sequence<>seq or r.draft_id<>local_draft_id or r.configuration_version<>config or r.input_digest<>h or r.payload_digest<>p_digest then raise exception 'TUX_MULTIDEVICE_LOCAL_POS_CONFLICT';end if;
 else
  if exists(select 1 from private.operations_multidevice_local_done_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) then raise exception 'TUX_MULTIDEVICE_LOCAL_POS_CONFLICT';end if;
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if (select count(*) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 or (select coalesce(max(writer_sequence),0) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 then raise exception 'TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED';end if;
  -- Authenticate canonical worker/day association, never client clock authority for opening a different day.
  if not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=actor) then raise exception 'TUX_MULTIDEVICE_WORKER_NOT_AUTHORIZED';end if;
  if exists(select 1 from public.orders where shop_id=s and idempotency_key=local_draft_id::text) or exists(select 1 from private.operations_multidevice_local_pos_receipts where shop_id=s and business_day_id=p_day and draft_id=local_draft_id) then raise exception 'TUX_MULTIDEVICE_LOCAL_POS_CONFLICT';end if;
  select jsonb_object_agg(k,o->k) into actual from jsonb_object_keys(p_projection-'items'-'payments') k;
  if actual is distinct from p_projection-'items'-'payments' or (select coalesce(jsonb_agg(x-'id' order by ord),'[]'::jsonb) from jsonb_array_elements(o->'items') with ordinality a(x,ord)) is distinct from p_projection->'items' or (select coalesce(jsonb_agg(x-'id' order by ord),'[]'::jsonb) from jsonb_array_elements(o->'payments') with ordinality a(x,ord)) is distinct from p_projection->'payments' then raise exception 'TUX_MULTIDEVICE_POS_PROJECTION_MISMATCH';end if;
  select last_allocated_display_order_no::bigint+1 into expected_internal from public.business_days where shop_id=s and id=p_day;
  select coalesce(max(coalesce((snapshot_json->>'posOrderNumber')::bigint,display_order_no)),0)+1 into expected_pos from public.orders where shop_id=s and business_day_id=p_day and source='POS';
  if o->>'displayOrderNo' is distinct from expected_internal::text or o->>'posOrderNumber' is distinct from expected_pos::text or o->>'displayOrderLabel' is distinct from 'POS-'||expected_pos::text then raise exception 'TUX_MULTIDEVICE_POS_SEQUENCE_MISMATCH';end if;
 end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');
 perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_env,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,ev);
 if r.command_id is null then insert into private.operations_multidevice_local_pos_receipts(shop_id,business_day_id,epoch,command_id,draft_id,event_id,writer_sequence,configuration_version,input_digest,payload_digest) values(s,p_day,p_epoch,p_command,local_draft_id,ev,seq,config,h,p_digest);end if;
 perform set_config('tux.managed_receipt_context',prior,true);
 return 'ACKNOWLEDGED';
exception when others then perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);raise;
end $$;
create or replace function public.tux_ops_managed_primary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;e bigint;base text[]:=array['dayId','epoch'];
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>1048576 then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 d:=(p_input->>'dayId')::uuid;e:=(p_input->>'epoch')::bigint;
 if e is null then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,e);
 if p_action='LOCAL_POS_CONFIG' and private.tux_ops_gateway_keys_v1(p_input,base||array['configurationVersion']) then
  return private.tux_ops_local_pos_config_v1(p_auth,p_device,d,e,(p_input->>'configurationVersion')::int);
 elsif p_action='MATERIALIZE_LOCAL_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','draft','projection','envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_local_pos_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,p_input->'draft',p_input->'projection',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_LOCAL_DONE' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','orderId','configurationVersion','expectedOrderRevision','envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_local_done_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,(p_input->>'orderId')::uuid,(p_input->>'configurationVersion')::int,(p_input->>'expectedOrderRevision')::bigint,p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='CLAIM_READY' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_ready_only_v1(p_auth,p_device,d,e);
 elsif p_action='CLAIM_MANAGED' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_managed_v1(p_auth,p_device,d,e);
 elsif p_action='CLAIM_SETTLEMENT' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_settlement_v1(p_auth,p_device,d,e);
 elsif p_action='MATERIALIZE_READY' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'READY',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='REJECT_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','rejectionId','serverInputDigest','reason']) then
  return private.tux_ops_ack_negative_pos_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,(p_input->>'rejectionId')::uuid,p_input->>'serverInputDigest',p_input->>'reason');
 elsif p_action='MATERIALIZE_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'POS',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_DONE' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'DONE',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='CLOSE_STATUS' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_primary_close_status_v1(p_auth,p_device,d,e);
 elsif p_action='CLOSE_FREEZE' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId']) then
  return to_jsonb(private.tux_ops_close_final_freeze_v1(p_auth,p_device,d,e,(p_input->>'sealId')::uuid));
 elsif p_action='CLOSE_VERIFY' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId','localFenceId','highwater','journalDigest','draftsResolved']) then
  return to_jsonb(private.tux_ops_close_verify_journal_v1(p_auth,p_device,d,e,(p_input->>'sealId')::uuid,(p_input->>'localFenceId')::uuid,(p_input->>'highwater')::bigint,p_input->>'journalDigest',(p_input->>'draftsResolved')::boolean));
 end if;
 raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';
end $$;
commit;
