-- Private typed secondary POS placement with immutable trusted canonical
-- projection. Still no public submit/claim route until matching transport.
begin;
create table private.operations_multidevice_pos_intents (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 draft_id uuid not null,configuration_version integer not null check(configuration_version>0),
 projection jsonb not null check(jsonb_typeof(projection)='object'),created_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id,command_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(shop_id,business_day_id,draft_id) references private.operations_multidevice_secondary_drafts(shop_id,business_day_id,draft_id) on delete restrict
);
alter table private.operations_multidevice_pos_intents enable row level security;
revoke all on private.operations_multidevice_pos_intents from public,anon,authenticated,service_role;

create function private.tux_ops_register_pos_draft_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_draft uuid) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; w private.operations_multidevice_writer_epochs%rowtype; r private.operations_multidevice_secondary_drafts%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 if p_draft is null then raise exception 'TUX_MULTIDEVICE_DRAFT_INVALID';end if;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=p.shop_id and business_day_id=p_day for update;
 select * into r from private.operations_multidevice_secondary_drafts where shop_id=p.shop_id and business_day_id=p_day and draft_id=p_draft for update;
 if r.draft_id is not null then
  if r.epoch<>w.epoch or r.device_id<>p_device or r.worker_id<>p.worker_id then raise exception 'TUX_MULTIDEVICE_DRAFT_INVALID';end if;
  return r.state;
 end if;
 if w.epoch is null or w.state<>'OPEN' or private.business_day_requires_recovery_v1((select started_at from public.business_days where shop_id=p.shop_id and id=p_day),clock_timestamp()) then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 if (select count(*) from private.operations_multidevice_secondary_drafts where shop_id=p.shop_id and business_day_id=p_day and device_id=p_device and state='OPEN')>=20 then raise exception 'TUX_MULTIDEVICE_DRAFT_LIMIT';end if;
 insert into private.operations_multidevice_secondary_drafts(shop_id,business_day_id,epoch,device_id,worker_id,presence_id,draft_id,state)
 values(p.shop_id,p_day,w.epoch,p_device,p.worker_id,p_presence,p_draft,'OPEN');
 return 'OPEN';
end $$;

create function private.tux_ops_pos_configuration_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_config integer) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; result jsonb;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p.shop_id::text,0));
 if p_config is null or (select max(version) from public.operations_configuration_snapshots where shop_id=p.shop_id) is distinct from p_config then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select bundle_json into result from public.operations_configuration_snapshots where shop_id=p.shop_id and version=p_config;
 return result;
end $$;

create function private.tux_ops_enqueue_pos_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_command uuid,p_config integer,p_draft jsonb,p_projection jsonb) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; row_draft private.operations_multidevice_secondary_drafts%rowtype; existing private.operations_multidevice_pos_intents%rowtype; d uuid; result jsonb; e bigint;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 if p_command is null or p_config is null or p_config<1 or jsonb_typeof(p_draft) is distinct from 'object' or octet_length(p_draft::text)>30000 or jsonb_typeof(p_projection) is distinct from 'object' or octet_length(p_projection::text)>65536 or p_draft->>'shopId' is distinct from p.shop_id::text or p_draft->>'businessDayId' is distinct from p_day::text then raise exception 'TUX_MULTIDEVICE_POS_INVALID';end if;
 d:=(p_draft->>'checkoutIntentKey')::uuid;
 if d is null or p_projection->>'idempotencyKey' is distinct from d::text or p_projection->>'source' is distinct from 'POS' or p_projection->>'status' is distinct from 'ACTIVE' or p_projection#>>'{checkoutSnapshot,configurationVersion}' is distinct from p_config::text or not coalesce(p_projection#>>'{fulfillment,behavior}' in ('TAKE_AWAY','DINE_IN'),false) then raise exception 'TUX_MULTIDEVICE_POS_INVALID';end if;
 select * into existing from private.operations_multidevice_pos_intents where shop_id=p.shop_id and business_day_id=p_day and command_id=p_command;
 if existing.command_id is not null then
  if existing.projection is distinct from p_projection or existing.configuration_version<>p_config or existing.draft_id<>d then raise exception 'TUX_MULTIDEVICE_COMMAND_CONFLICT';end if;
  return private.tux_ops_protocol_enqueue_v1(p_auth,p_device,p_day,p_presence,p_command,'PLACE_ORDER',jsonb_build_object('draft',p_draft),null,p_config);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p.shop_id::text,0));
 if (select max(version) from public.operations_configuration_snapshots where shop_id=p.shop_id) is distinct from p_config then raise exception 'TUX_MULTIDEVICE_STALE_CONFIGURATION';end if;
 select epoch into e from private.operations_multidevice_writer_epochs where shop_id=p.shop_id and business_day_id=p_day;
 select * into row_draft from private.operations_multidevice_secondary_drafts where shop_id=p.shop_id and business_day_id=p_day and draft_id=d for update;
 if row_draft.draft_id is null or row_draft.state<>'OPEN' or row_draft.epoch<>e or row_draft.worker_id<>p.worker_id or row_draft.device_id<>p_device then raise exception 'TUX_MULTIDEVICE_DRAFT_INVALID';end if;
 if exists(select 1 from private.operations_multidevice_pos_intents pi join private.operations_multidevice_commands c on c.shop_id=pi.shop_id and c.business_day_id=pi.business_day_id and c.command_id=pi.command_id where pi.shop_id=p.shop_id and pi.business_day_id=p_day and pi.draft_id=d and c.state in ('QUEUED','CLAIMED','ACKNOWLEDGED')) then raise exception 'TUX_MULTIDEVICE_DRAFT_ALREADY_SUBMITTED';end if;
 result:=private.tux_ops_protocol_enqueue_v1(p_auth,p_device,p_day,p_presence,p_command,'PLACE_ORDER',jsonb_build_object('draft',p_draft),null,p_config);
 insert into private.operations_multidevice_pos_intents(shop_id,business_day_id,epoch,command_id,draft_id,configuration_version,projection) values(p.shop_id,p_day,e,p_command,d,p_config,p_projection);
 return result;
end $$;

create function private.tux_ops_materialize_pos_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_env jsonb,p_digest text,p_plan jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;c private.operations_multidevice_commands%rowtype;pi private.operations_multidevice_pos_intents%rowtype;
 o jsonb:=p_env#>'{payload,order}';v_cmd uuid;ev uuid;seq bigint;expected_internal bigint;expected_pos bigint;actual jsonb;result text;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_env->>'writerProtocolVersion' is distinct from '1' or p_env->>'writerEpoch' is distinct from p_epoch::text or p_env->>'writerDeviceId' is distinct from p_device::text or p_env->>'shopId' is distinct from s::text or p_env->>'businessDayId' is distinct from p_day::text or p_env->>'eventType' is distinct from 'ORDER_PLACED' or p_env->>'aggregateType' is distinct from 'ORDER' or p_env#>>'{payload,eventType}' is distinct from 'ORDER_PLACED' or p_digest is null or p_digest !~ '^[a-f0-9]{64}$' then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 v_cmd:=(p_env->>'secondaryCommandId')::uuid;ev:=(p_env->>'eventId')::uuid;seq:=(p_env->>'writerSequence')::bigint;
 if v_cmd is null or ev is null or seq is null or seq not between 1 and 1000000 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=v_cmd for update;
 select * into pi from private.operations_multidevice_pos_intents where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=v_cmd;
 if c.command_id is null or pi.command_id is null or c.command_kind<>'PLACE_ORDER' or c.state not in ('CLAIMED','ACKNOWLEDGED') or o->>'operatorWorkerId' is distinct from c.requester_worker_id::text or o->>'id' is distinct from p_env->>'aggregateId' or o->>'shopId' is distinct from s::text or o->>'businessDayId' is distinct from p_day::text or p_env#>>'{payload,configurationVersion}' is distinct from pi.configuration_version::text then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 if c.state='ACKNOWLEDGED' then
  if c.receipt_ids is distinct from array[ev] then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 else
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if o#>>'{lifecycle,revision}' is distinct from '0' or o->'onlinePaymentIntent' is not null or o->'onlineOrderNumber' is not null then raise exception 'TUX_MULTIDEVICE_POS_PROJECTION_MISMATCH';end if;
  select jsonb_object_agg(k,o->k) into actual from jsonb_object_keys(pi.projection- 'items'- 'payments') k;
  if actual is distinct from pi.projection-'items'-'payments' then raise exception 'TUX_MULTIDEVICE_POS_PROJECTION_MISMATCH';end if;
  if (select coalesce(jsonb_agg(x-'id' order by ord),'[]'::jsonb) from jsonb_array_elements(o->'items') with ordinality a(x,ord)) is distinct from pi.projection->'items'
  or (select coalesce(jsonb_agg(x-'id' order by ord),'[]'::jsonb) from jsonb_array_elements(o->'payments') with ordinality a(x,ord)) is distinct from pi.projection->'payments' then raise exception 'TUX_MULTIDEVICE_POS_PROJECTION_MISMATCH';end if;
  select last_allocated_display_order_no::bigint+1 into expected_internal from public.business_days where shop_id=s and id=p_day;
  select coalesce(max(coalesce((snapshot_json->>'posOrderNumber')::bigint,display_order_no)),0)+1 into expected_pos from public.orders where shop_id=s and business_day_id=p_day and source='POS';
  if o->>'displayOrderNo' is distinct from expected_internal::text or o->>'posOrderNumber' is distinct from expected_pos::text or o->>'displayOrderLabel' is distinct from 'POS-'||expected_pos::text then raise exception 'TUX_MULTIDEVICE_POS_SEQUENCE_MISMATCH';end if;
 end if;
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_env,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,ev);
 update private.operations_multidevice_secondary_drafts set state='RESOLVED',resolved_at=clock_timestamp() where shop_id=s and business_day_id=p_day and draft_id=pi.draft_id and state='OPEN';
 return private.tux_ops_protocol_ack_command_v1(p_auth,p_device,p_day,p_epoch,v_cmd,array[ev]);
end $$;
revoke all on function private.tux_ops_register_pos_draft_v1(uuid,uuid,uuid,uuid,text,uuid),private.tux_ops_pos_configuration_v1(uuid,uuid,uuid,uuid,text,integer),private.tux_ops_enqueue_pos_v1(uuid,uuid,uuid,uuid,text,uuid,integer,jsonb,jsonb),private.tux_ops_materialize_pos_v1(uuid,uuid,uuid,bigint,jsonb,text,jsonb) from public,anon,authenticated,service_role;
commit;
