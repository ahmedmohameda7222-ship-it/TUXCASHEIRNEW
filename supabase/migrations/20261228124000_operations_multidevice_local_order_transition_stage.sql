-- Dormant exact local primary ordinary pickup and paid POS cancellation/undo.
-- Paid POS Done keeps the existing 099000 receipt relation and replay route.
-- No public RPC, grant or activation. Gateway must supply private active-write
-- xid scope for activated prepared days and derive plan/digest from parsed wire.
begin;
create table private.operations_multidevice_local_order_transition_receipts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 command_kind text not null check(command_kind in ('READY_FOR_PICKUP','MARK_DONE','CANCEL_ORDER','UNDO_DONE')),
 order_id uuid not null,event_id uuid not null unique,writer_sequence bigint not null,
 worker_id uuid not null,input_digest text not null check(input_digest~'^[0-9a-f]{64}$'),
 configuration_version integer,expected_revision bigint not null check(expected_revision>=0),
 payload_digest text not null check(payload_digest~'^[0-9a-f]{64}$'),
 primary key(shop_id,business_day_id,epoch,command_id),
 unique(shop_id,business_day_id,order_id,expected_revision),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 check((command_kind='READY_FOR_PICKUP' and configuration_version is null) or (command_kind<>'READY_FOR_PICKUP' and configuration_version is not null and configuration_version>0))
);
alter table private.operations_multidevice_local_order_transition_receipts enable row level security;
revoke all on private.operations_multidevice_local_order_transition_receipts from public,anon,authenticated,service_role;
create function private.tux_ops_local_order_transition_receipt_immutable_v1() returns trigger language plpgsql set search_path=pg_catalog as $$
begin raise exception 'TUX_MANAGED_LOCAL_ORDER_RECEIPT_IMMUTABLE';end $$;
revoke all on function private.tux_ops_local_order_transition_receipt_immutable_v1() from public,anon,authenticated,service_role;
create trigger tux_local_order_transition_receipt_immutable before update or delete on private.operations_multidevice_local_order_transition_receipts for each row execute function private.tux_ops_local_order_transition_receipt_immutable_v1();
create trigger tux_command_identity_local_order_transition before insert on private.operations_multidevice_local_order_transition_receipts for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');

create function private.tux_ops_assert_local_order_transition_v1(
 p_shop uuid,p_day uuid,p_kind text,p_input jsonb,p_revision bigint,p_config int,p_payload jsonb,p_actor uuid
) returns void language plpgsql set search_path=pg_catalog,public,private as $$
declare o public.orders%rowtype;old jsonb;n jsonb:=p_payload->'order';t jsonb:=p_payload->'transition';expected_event text;expected_status text;life jsonb;old_life jsonb;expected_life jsonb;reason jsonb;reason_row jsonb;note text;paid_pos boolean;online_pickup boolean;current_config int;event_at timestamptz;
begin
 expected_event:=case p_kind when 'READY_FOR_PICKUP' then 'ORDER_READY_FOR_PICKUP' when 'MARK_DONE' then 'ORDER_MARKED_DONE' when 'CANCEL_ORDER' then 'ORDER_CANCELLED' when 'UNDO_DONE' then 'ORDER_DONE_UNDONE' end;
 expected_status:=case p_kind when 'READY_FOR_PICKUP' then 'ACTIVE' when 'MARK_DONE' then 'DONE' when 'CANCEL_ORDER' then 'CANCELLED' when 'UNDO_DONE' then 'ACTIVE' end;
 if expected_event is null or p_revision is null or p_revision<0 or p_revision>=9007199254740991
 or (p_kind='READY_FOR_PICKUP' and p_config is not null) or (p_kind<>'READY_FOR_PICKUP' and (p_config is null or p_config<1))
 or not private.tux_ops_gateway_keys_v1(p_input,case when p_kind='CANCEL_ORDER' then array['orderId','reasonCodeId','foodPrepared','note'] else array['orderId'] end)
 then raise exception 'TUX_MANAGED_LOCAL_ORDER_INPUT_INVALID';end if;
 if p_kind='MARK_DONE' then
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
  select max(version) into current_config from public.operations_configuration_snapshots where shop_id=p_shop;
  if current_config is distinct from p_config then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 end if;
 select * into o from public.orders where shop_id=p_shop and business_day_id=p_day and id=(p_input->>'orderId')::uuid for update;
 old:=o.snapshot_json;life:=n->'lifecycle';old_life:=old->'lifecycle';event_at:=(t->>'at')::timestamptz;
 if o.id is null or o.operational_revision is distinct from p_revision or n->>'id' is distinct from o.id::text
 or n-'status'-'lifecycle'-'payments'-'onlinePaymentSettlement' is distinct from old-'status'-'lifecycle'-'payments'-'onlinePaymentSettlement'
 or n->>'status' is distinct from expected_status or life->>'revision' is distinct from (p_revision+1)::text
 or t->>'workerId' is distinct from p_actor::text or t->>'eventType' is distinct from expected_event
 or t->>'revision' is distinct from (p_revision+1)::text or t->>'fromStatus' is distinct from o.status
 or t->>'toStatus' is distinct from expected_status or event_at is null or p_payload->'deliveryFailedExpense' is distinct from 'null'::jsonb
 then raise exception 'TUX_MANAGED_LOCAL_ORDER_STALE_OR_IMMUTABLE';end if;
 online_pickup:=o.source='ONLINE' and o.order_type_behavior_snapshot='TAKE_AWAY' and jsonb_typeof(old->'onlinePaymentIntent')='object' and not(old ? 'onlinePaymentSettlement') and old->'payments'='[]'::jsonb and not exists(select 1 from public.payments where shop_id=p_shop and order_id=o.id);
 paid_pos:=o.source='POS' and o.order_type_behavior_snapshot in ('TAKE_AWAY','DINE_IN') and not(old ? 'onlinePaymentIntent') and not(old ? 'onlinePaymentSettlement') and jsonb_typeof(old->'payments')='array';
 if paid_pos then
  paid_pos:=jsonb_array_length(old->'payments') between 1 and 2
   and (select count(*) from public.payments where shop_id=p_shop and order_id=o.id)=jsonb_array_length(old->'payments')
   and (select sum(allocated_minor) from public.payments where shop_id=p_shop and order_id=o.id) is not distinct from o.total_minor::numeric
   and not exists(select 1 from jsonb_array_elements(old->'payments') with ordinality x(part,part_index) left join public.payments pay on pay.shop_id=p_shop and pay.order_id=o.id and pay.part_index=x.part_index and pay.id::text=x.part->>'id'
   where pay.id is null or pay.payment_method_id::text is distinct from x.part#>>'{method,id}' or pay.allocated_minor::text is distinct from x.part->>'allocatedMinor' or pay.received_minor::text is distinct from x.part->>'receivedMinor' or pay.change_minor::text is distinct from x.part->>'changeMinor');
 end if;
 if p_kind='READY_FOR_PICKUP' then
  if not coalesce(online_pickup,false) or o.status<>'ACTIVE' or old_life->>'readyForPickupAt' is not null or old_life->>'dispatchedAt' is not null or old_life->>'doneAt' is not null or p_payload->'inventoryMovements' is distinct from '[]'::jsonb then raise exception 'TUX_MANAGED_LOCAL_ORDER_TRANSITION_INVALID';end if;
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,'readyForPickupAt',t->>'at');
 elsif p_kind='MARK_DONE' then
  if not coalesce(online_pickup,false) or o.status<>'ACTIVE' or old_life->>'readyForPickupAt' is null
  or n#>>'{onlinePaymentSettlement,workerId}' is distinct from p_actor::text or n#>>'{onlinePaymentSettlement,settledAt}' is distinct from t->>'at'
  then raise exception 'TUX_MANAGED_LOCAL_ORDER_TRANSITION_INVALID';end if;
  -- New first collection uses immutable requested tender and exact available
  -- payment configuration. Legacy paid POS Done remains 099000 exclusively.
  perform private.tux_ops_assert_requested_tender_v1(p_shop,p_config,old,n);
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,'doneAt',t->>'at');
 elsif p_kind='CANCEL_ORDER' then
  if o.status<>'ACTIVE' or not(coalesce(paid_pos,false) or coalesce(online_pickup,false)) or old_life->>'dispatchedAt' is not null or jsonb_typeof(p_input->'foodPrepared') is distinct from 'boolean' then raise exception 'TUX_MANAGED_LOCAL_ORDER_TRANSITION_INVALID';end if;
  note:=p_input->>'note';reason:=life->'cancellation';
  if note is not null and (jsonb_typeof(p_input->'note') is distinct from 'string' or length(note)>240 or btrim(note)<>note or note~'[[:cntrl:]<>]') then raise exception 'TUX_MANAGED_LOCAL_ORDER_TRANSITION_INVALID';end if;
  select r into reason_row from public.operations_configuration_snapshots cs cross join lateral jsonb_array_elements(coalesce(cs.bundle_json#>'{snapshot,reasonCodes}','[]'::jsonb)) r
   where cs.shop_id=p_shop and cs.version=p_config and r->>'id'=p_input->>'reasonCodeId' and r->>'family'='CANCELLATION' and r->>'active'='true';
  if reason_row is null or reason->'reasonCode' is distinct from jsonb_build_object('id',reason_row->'id','key',reason_row->'key','family',reason_row->'family','label',reason_row->'label','version',reason_row->'version','scope',reason_row->'scope')
  or reason->>'reason' is distinct from reason_row->>'label' or t->>'reason' is distinct from reason_row->>'label'
  or reason->>'workerId' is distinct from p_actor::text or reason->>'workerName' is distinct from t->>'workerName' or reason->>'at' is distinct from t->>'at'
  or coalesce(reason->>'note','') is distinct from coalesce(note,'') or reason->'foodPrepared' is distinct from p_input->'foodPrepared'
  or t->'foodPrepared' is distinct from p_input->'foodPrepared'
  or reason->>'stockRestored' is distinct from (not(p_input->>'foodPrepared')::boolean)::text
  or t->>'stockRestored' is distinct from reason->>'stockRestored'
  then raise exception 'TUX_MANAGED_LOCAL_ORDER_REASON_MISMATCH';end if;
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,'doneAt',null,'cancellation',reason);
 elsif p_kind='UNDO_DONE' then
  -- Validate elapsed time at immutable local event time, not delayed sync time.
  if not coalesce(paid_pos,false) or o.status<>'DONE' or old_life->>'doneAt' is null
  or event_at<(old_life->>'doneAt')::timestamptz or event_at>(old_life->>'doneAt')::timestamptz+interval '8 seconds'
  then raise exception 'TUX_MANAGED_LOCAL_ORDER_UNDO_WINDOW';end if;
  expected_life:=old_life||jsonb_build_object('revision',p_revision+1,'doneAt',null);
 end if;
 if life is distinct from expected_life or (p_kind<>'MARK_DONE' and (n->'payments' is distinct from old->'payments' or n->'onlinePaymentSettlement' is distinct from old->'onlinePaymentSettlement'))
 then raise exception 'TUX_MANAGED_LOCAL_ORDER_TRANSITION_INVALID';end if;
end $$;

create function private.tux_ops_materialize_local_order_transition_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_kind text,p_input jsonb,p_config int,p_revision bigint,p_env jsonb,p_digest text,p_plan jsonb
) returns text language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_local_order_transition_receipts%rowtype;n jsonb:=p_env#>'{payload,order}';ev uuid;seq bigint;actor uuid;oid uuid;event_name text;h text;prior text;result text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 event_name:=case p_kind when 'READY_FOR_PICKUP' then 'ORDER_READY_FOR_PICKUP' when 'MARK_DONE' then 'ORDER_MARKED_DONE' when 'CANCEL_ORDER' then 'ORDER_CANCELLED' when 'UNDO_DONE' then 'ORDER_DONE_UNDONE' end;
 if p_command is null or p_revision is null or p_revision<0 or p_revision>=9007199254740991 or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or event_name is null or p_env ? 'secondaryCommandId'
 or (p_kind='READY_FOR_PICKUP' and p_config is not null) or (p_kind<>'READY_FOR_PICKUP' and (p_config is null or p_config<1))
 or p_env->>'writerProtocolVersion' is distinct from '1' or p_env->>'writerEpoch' is distinct from p_epoch::text
 or p_env->>'writerDeviceId' is distinct from p_device::text or p_env->>'shopId' is distinct from s::text or p_env->>'businessDayId' is distinct from p_day::text
 or p_env->>'eventType' is distinct from event_name or p_env->>'aggregateType' is distinct from 'ORDER' or p_env#>>'{payload,eventType}' is distinct from event_name
 or p_env->>'createdAt' is distinct from p_env#>>'{payload,transition,at}'
 or n->>'id' is distinct from p_env->>'aggregateId' or n->>'id' is distinct from p_input->>'orderId' or n->>'shopId' is distinct from s::text or n->>'businessDayId' is distinct from p_day::text
 then raise exception 'TUX_MANAGED_LOCAL_ORDER_RECEIPT_INVALID';end if;
 ev:=(p_env->>'eventId')::uuid;seq:=(p_env->>'writerSequence')::bigint;oid:=(n->>'id')::uuid;actor:=(p_env#>>'{payload,transition,workerId}')::uuid;
 if ev is null or seq is null or seq not between 1 and 1000000 or actor is null or oid is null then raise exception 'TUX_MANAGED_LOCAL_ORDER_RECEIPT_INVALID';end if;
 h:=encode(sha256(convert_to(jsonb_build_object('kind',p_kind,'input',p_input,'config',p_config,'revision',p_revision,'worker',actor)::text,'UTF8')),'hex');
 select * into r from private.operations_multidevice_local_order_transition_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.event_id<>ev or r.writer_sequence<>seq or r.order_id<>oid or r.input_digest<>h or r.payload_digest<>p_digest then raise exception 'TUX_MANAGED_LOCAL_ORDER_RECEIPT_CONFLICT';end if;
 else
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if (select count(*) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 or (select coalesce(max(writer_sequence),0) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 then raise exception 'TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED';end if;
  if not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=actor) then raise exception 'TUX_MULTIDEVICE_WORKER_NOT_AUTHORIZED';end if;
  if p_config is not null then perform private.tux_ops_local_pos_config_v1(p_auth,p_device,p_day,p_epoch,p_config);end if;
  perform private.tux_ops_assert_local_order_transition_v1(s,p_day,p_kind,p_input,p_revision,p_config,p_env->'payload',actor);
 end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');
 perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_env,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MANAGED_LOCAL_ORDER_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,ev);
 if r.command_id is null then
  insert into private.operations_multidevice_local_order_transition_receipts(shop_id,business_day_id,epoch,command_id,command_kind,order_id,event_id,writer_sequence,worker_id,input_digest,configuration_version,expected_revision,payload_digest)
  values(s,p_day,p_epoch,p_command,p_kind,oid,ev,seq,actor,h,p_config,p_revision,p_digest);
 end if;
 perform set_config('tux.managed_receipt_context',prior,true);
 return 'ACKNOWLEDGED';
exception when others then perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);raise;
end $$;
revoke all on function private.tux_ops_assert_local_order_transition_v1(uuid,uuid,text,jsonb,bigint,int,jsonb,uuid),private.tux_ops_materialize_local_order_transition_v1(uuid,uuid,uuid,bigint,uuid,text,jsonb,int,bigint,jsonb,text,jsonb) from public,anon,authenticated,service_role;
commit;
