-- Staged multi-device protocol foundation ONLY. No public RPC, API route,
-- activation trigger, existing write-path change, or grant is introduced here.
-- JOURNAL_VERIFIED is not authority to close or transfer a Business Day: a
-- later compatible client + all financial/draft/attendance fences must be wired.
begin;

create table private.operations_multidevice_writer_epochs (
 shop_id uuid not null,
 business_day_id uuid not null,
 epoch bigint generated always as identity,
 writer_device_id uuid not null,
 activation_id uuid not null unique,
 state text not null default 'OPEN' check(state in ('OPEN','SEAL_REQUESTED','JOURNAL_VERIFIED')),
 seal_id uuid unique,
 local_fence_id uuid unique,
 sealed_highwater bigint check(sealed_highwater between 0 and 1000000),
 sealed_digest text check(sealed_digest ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 verified_at timestamptz,
 primary key(shop_id,business_day_id,epoch),
 foreign key(shop_id,business_day_id) references public.business_days(shop_id,id) on delete restrict,
 foreign key(shop_id,writer_device_id) references public.devices(shop_id,id) on delete restrict,
 check((state='OPEN' and seal_id is null and local_fence_id is null and sealed_highwater is null and sealed_digest is null and verified_at is null)
   or (state='SEAL_REQUESTED' and seal_id is not null and local_fence_id is null and sealed_highwater is null and sealed_digest is null and verified_at is null)
   or (state='JOURNAL_VERIFIED' and seal_id is not null and local_fence_id is not null and sealed_highwater is not null and sealed_digest is not null and verified_at is not null))
);
-- This stage has NO epoch retirement or transfer operation, including timeout.
-- A later safe-close/handoff migration may retain terminal historical epochs.
create unique index operations_multidevice_one_writer_per_shop on private.operations_multidevice_writer_epochs(shop_id);
alter table private.operations_multidevice_writer_epochs enable row level security;
revoke all on private.operations_multidevice_writer_epochs from public,anon,authenticated,service_role;
revoke all on sequence private.operations_multidevice_writer_epochs_epoch_seq from public,anon,authenticated,service_role;

-- Only the later authenticated Worker PIN adapter may establish presence. A
-- device presence refers to the same accounting session; it does not create
-- or edit Worker Session history. No presence creation function is exposed.
create table private.operations_multidevice_presence (
 id uuid primary key,
 shop_id uuid not null,
 business_day_id uuid not null,
 device_id uuid not null,
 worker_id uuid not null,
 worker_session_id uuid not null,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 created_at timestamptz not null default clock_timestamp(),
 unique(shop_id,id),
 foreign key(shop_id,business_day_id) references public.business_days(shop_id,id) on delete restrict,
 foreign key(shop_id,device_id) references public.devices(shop_id,id) on delete restrict,
 foreign key(shop_id,worker_id) references public.workers(shop_id,id) on delete restrict,
 foreign key(shop_id,worker_session_id) references public.worker_sessions(shop_id,id) on delete restrict,
 check(expires_at>created_at), check(revoked_at is null or revoked_at>=created_at)
);
create index operations_multidevice_presence_scope on private.operations_multidevice_presence(shop_id,business_day_id,device_id,worker_id);
alter table private.operations_multidevice_presence enable row level security;
revoke all on private.operations_multidevice_presence from public,anon,authenticated,service_role;

create table private.operations_multidevice_commands (
 shop_id uuid not null,
 business_day_id uuid not null,
 epoch bigint not null,
 command_id uuid not null,
 requester_device_id uuid not null,
 requester_worker_id uuid not null,
 requester_presence_id uuid not null,
 command_kind text not null check(command_kind in ('PLACE_ORDER','READY_FOR_PICKUP','DISPATCH_DELIVERY','MARK_DONE','UNDO_DONE','CANCEL_ORDER','RETURN_DELIVERY')),
 command_input jsonb not null check(jsonb_typeof(command_input)='object' and octet_length(command_input::text)<=32768),
 input_digest text not null check(input_digest ~ '^[0-9a-f]{64}$'),
 expected_order_revision bigint check(expected_order_revision>=0),
 expected_configuration_version integer check(expected_configuration_version>0),
 state text not null default 'QUEUED' check(state in ('QUEUED','CLAIMED','ACKNOWLEDGED','REJECTED')),
 admission_no bigint generated always as identity unique,
 queued_at timestamptz not null default clock_timestamp(),
 claimed_at timestamptz,
 completed_at timestamptz,
 receipt_ids uuid[],
 rejected_reason text check(rejected_reason in ('VALIDATION_FAILED','STALE_ORDER_REVISION','STALE_CONFIGURATION','BUSINESS_DAY_RECOVERY_REQUIRED','STOCK_UNAVAILABLE','WORKER_NOT_AUTHORIZED')),
 primary key(shop_id,business_day_id,command_id),
 unique(shop_id,business_day_id,epoch,command_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(shop_id,requester_device_id) references public.devices(shop_id,id) on delete restrict,
 foreign key(shop_id,requester_worker_id) references public.workers(shop_id,id) on delete restrict,
 foreign key(shop_id,requester_presence_id) references private.operations_multidevice_presence(shop_id,id) on delete restrict,
 check((command_kind='PLACE_ORDER' and expected_configuration_version is not null and expected_order_revision is null)
    or (command_kind<>'PLACE_ORDER' and expected_order_revision is not null)),
 check((state='QUEUED' and claimed_at is null and completed_at is null and receipt_ids is null and rejected_reason is null)
   or (state='CLAIMED' and claimed_at is not null and completed_at is null and receipt_ids is null and rejected_reason is null)
   or (state='ACKNOWLEDGED' and claimed_at is not null and completed_at is not null and receipt_ids is not null and cardinality(receipt_ids)>0 and rejected_reason is null)
   or (state='REJECTED' and claimed_at is not null and completed_at is not null and receipt_ids is null and rejected_reason is not null))
);
create index operations_multidevice_pending_commands on private.operations_multidevice_commands(shop_id,business_day_id,epoch,admission_no)
 where state in ('QUEUED','CLAIMED');
-- At most one command can be materializing for a single writer epoch.
create unique index operations_multidevice_one_claimed_command on private.operations_multidevice_commands(shop_id,business_day_id,epoch) where state='CLAIMED';
alter table private.operations_multidevice_commands enable row level security;
revoke all on private.operations_multidevice_commands from public,anon,authenticated,service_role;
revoke all on sequence private.operations_multidevice_commands_admission_no_seq from public,anon,authenticated,service_role;

create table private.operations_multidevice_journal_receipts (
 shop_id uuid not null,
 business_day_id uuid not null,
 epoch bigint not null,
 writer_sequence bigint not null check(writer_sequence between 1 and 1000000),
 event_id uuid not null unique,
 payload_digest text not null check(payload_digest ~ '^[0-9a-f]{64}$'),
 secondary_command_id uuid,
 primary key(shop_id,business_day_id,epoch,writer_sequence),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(shop_id,event_id) references public.operations_sync_event_receipts(shop_id,event_id) on delete restrict,
 foreign key(shop_id,business_day_id,epoch,secondary_command_id) references private.operations_multidevice_commands(shop_id,business_day_id,epoch,command_id) on delete restrict
);
create index operations_multidevice_journal_command on private.operations_multidevice_journal_receipts(shop_id,business_day_id,epoch,secondary_command_id) where secondary_command_id is not null;
alter table private.operations_multidevice_journal_receipts enable row level security;
revoke all on private.operations_multidevice_journal_receipts from public,anon,authenticated,service_role;

-- Every protocol mutation serializes using the existing canonical finance/day
-- lock and rechecks scope after locking. No long-lived external credential is
-- accepted here; callers will later be a separately verified internal adapter.
create function private.tux_ops_protocol_lock_scope_v1(p_auth uuid,p_device uuid,p_day uuid) returns uuid
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'TUX_MULTIDEVICE_UNSUPPORTED_ISOLATION';end if;
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
 join public.shops sh on sh.id=d.shop_id where d.id=p_device and d.shop_id=s and d.auth_user_id=p_auth and d.active
 and m.role='OPERATIONS_DEVICE' and m.active and sh.active and sh.lifecycle_state='ACTIVE' for share of d,m,sh;
 if not found then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform 1 from public.business_days where shop_id=s and id=p_day and status='OPEN' for update;
 if not found then raise exception 'TUX_MULTIDEVICE_DAY_NOT_OPEN';end if;
 return s;
end $$;

create function private.tux_ops_protocol_presence_v1(p_shop uuid,p_device uuid,p_day uuid,p_presence uuid)
returns private.operations_multidevice_presence language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype;
begin
 select pr.* into p from private.operations_multidevice_presence pr
 join public.worker_sessions ws on ws.id=pr.worker_session_id and ws.shop_id=pr.shop_id and ws.business_day_id=pr.business_day_id and ws.worker_id=pr.worker_id
 join public.workers w on w.id=pr.worker_id and w.shop_id=pr.shop_id
 where pr.id=p_presence and pr.shop_id=p_shop and pr.business_day_id=p_day and pr.device_id=p_device and pr.revoked_at is null
 and pr.expires_at>clock_timestamp() and ws.ended_at is null and w.active for share of pr,ws,w;
 if p.id is null then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
 return p;
end $$;

create function private.tux_ops_protocol_writer_v1(p_shop uuid,p_device uuid,p_day uuid,p_epoch bigint)
returns private.operations_multidevice_writer_epochs language plpgsql set search_path=pg_catalog,public,private as $$
declare w private.operations_multidevice_writer_epochs%rowtype;
begin
 select * into w from private.operations_multidevice_writer_epochs where shop_id=p_shop and business_day_id=p_day and epoch=p_epoch and writer_device_id=p_device for update;
 if w.epoch is null then raise exception 'TUX_MULTIDEVICE_WRITER_STALE';end if;
 return w;
end $$;

create function private.tux_ops_protocol_claim_writer_v1(p_auth uuid,p_device uuid,p_day uuid,p_activation uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
begin
 if p_activation is null then raise exception 'TUX_MULTIDEVICE_ACTIVATION_INVALID';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s for update;
 if w.epoch is not null then
  if w.business_day_id<>p_day or w.writer_device_id<>p_device or w.activation_id<>p_activation then raise exception 'TUX_MULTIDEVICE_WRITER_ALREADY_CLAIMED';end if;
  return jsonb_build_object('epoch',w.epoch,'state',w.state);
 end if;
 -- A fresh protocol day must be claimed in the future *same opening
 -- transaction*, before any legacy or new-mode receipt and economic fact.
 -- An existing open day cannot be silently assigned a new empty journal.
 if exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.envelope_json->>'businessDayId'=p_day::text)
 or exists(select 1 from public.orders where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.expenses where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.inventory_movements where shop_id=s and business_day_id=p_day)
 or exists(select 1 from private.direct_purchase_payments p join private.direct_purchases dp on dp.id=p.purchase_id where dp.shop_id=s and p.business_day_id=p_day)
 or exists(select 1 from public.reconciliations where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.cashier_reconciliations where shop_id=s and business_day_id=p_day)
 then raise exception 'TUX_MULTIDEVICE_EXISTING_HISTORY_REQUIRES_RECOVERY';end if;
 insert into private.operations_multidevice_writer_epochs(shop_id,business_day_id,writer_device_id,activation_id)
 values(s,p_day,p_device,p_activation) returning * into w;
 return jsonb_build_object('epoch',w.epoch,'state',w.state);
end $$;

create function private.tux_ops_protocol_command_summary_v1(c private.operations_multidevice_commands) returns jsonb
language sql stable set search_path=pg_catalog as $$
 select jsonb_build_object('commandId',c.command_id,'state',c.state,'receiptIds',c.receipt_ids,'reason',c.rejected_reason)
$$;

create function private.tux_ops_protocol_enqueue_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_command uuid,p_kind text,p_input jsonb,p_expected_revision bigint,p_configuration integer) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; p private.operations_multidevice_presence%rowtype; w private.operations_multidevice_writer_epochs%rowtype; c private.operations_multidevice_commands%rowtype; h text;
begin
 if p_command is null or p_kind is null or p_kind not in ('PLACE_ORDER','READY_FOR_PICKUP','DISPATCH_DELIVERY','MARK_DONE','UNDO_DONE','CANCEL_ORDER','RETURN_DELIVERY')
 or jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>32768
 or (p_expected_revision is not null and p_expected_revision<0) or (p_configuration is not null and p_configuration<=0)
 or (p_kind='PLACE_ORDER' and (p_configuration is null or p_expected_revision is not null)) or (p_kind<>'PLACE_ORDER' and p_expected_revision is null)
 then raise exception 'TUX_MULTIDEVICE_COMMAND_INVALID';end if;
 -- This is a staged transport envelope only. Before granting a live adapter,
 -- validate each discriminant's full business payload with the domain parser.
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 p:=private.tux_ops_protocol_presence_v1(s,p_device,p_day,p_presence);
 h:=encode(sha256(convert_to(jsonb_build_object('kind',p_kind,'input',p_input,'expectedRevision',p_expected_revision,'configuration',p_configuration)::text,'UTF8')),'hex');
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and command_id=p_command for update;
 if c.command_id is not null then
  if c.requester_device_id<>p_device or c.requester_worker_id<>p.worker_id or c.input_digest<>h then raise exception 'TUX_MULTIDEVICE_COMMAND_CONFLICT';end if;
  return private.tux_ops_protocol_command_summary_v1(c);
 end if;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day for update;
 if w.epoch is null or w.state<>'OPEN' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 if p_kind='PLACE_ORDER' and private.business_day_requires_recovery_v1((select started_at from public.business_days where id=p_day and shop_id=s),clock_timestamp()) then raise exception 'TUX_MULTIDEVICE_BUSINESS_DAY_RECOVERY_REQUIRED';end if;
 insert into private.operations_multidevice_commands(shop_id,business_day_id,epoch,command_id,requester_device_id,requester_worker_id,requester_presence_id,command_kind,command_input,input_digest,expected_order_revision,expected_configuration_version)
 values(s,p_day,w.epoch,p_command,p_device,p.worker_id,p_presence,p_kind,p_input,h,p_expected_revision,p_configuration) returning * into c;
 return private.tux_ops_protocol_command_summary_v1(c);
end $$;

create function private.tux_ops_protocol_claim_next_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; c private.operations_multidevice_commands%rowtype;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day); w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if w.state='JOURNAL_VERIFIED' then return null;end if;
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and state in ('CLAIMED','QUEUED')
 order by case when state='CLAIMED' then 0 else 1 end,admission_no limit 1 for update;
 if c.command_id is null then return null;end if;
 if c.state='QUEUED' then update private.operations_multidevice_commands set state='CLAIMED',claimed_at=clock_timestamp()
 where shop_id=s and business_day_id=p_day and command_id=c.command_id returning * into c;end if;
 -- Actor is stored from verified presence, not a requester-supplied payload.
 return private.tux_ops_protocol_command_summary_v1(c)||jsonb_build_object('kind',c.command_kind,'input',c.command_input,'inputDigest',c.input_digest,
  'workerId',c.requester_worker_id,'requesterDeviceId',c.requester_device_id,'expectedOrderRevision',c.expected_order_revision,'expectedConfigurationVersion',c.expected_configuration_version);
end $$;

create function private.tux_ops_protocol_register_receipt_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_sequence bigint,p_event uuid) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; r public.operations_sync_event_receipts%rowtype; prior private.operations_multidevice_journal_receipts%rowtype; command uuid;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day); w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_sequence is null or p_sequence not between 1 and 1000000 or p_event is null then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 select * into r from public.operations_sync_event_receipts where shop_id=s and event_id=p_event for share;
 if r.event_id is null or r.payload_sha256 !~ '^[0-9a-f]{64}$'
 or r.envelope_json->>'businessDayId' is distinct from p_day::text or r.envelope_json->>'shopId' is distinct from s::text
 or r.envelope_json->>'eventId' is distinct from p_event::text or r.envelope_json->>'writerProtocolVersion' is distinct from '1'
 or r.envelope_json->>'writerEpoch' is distinct from p_epoch::text or r.envelope_json->>'writerSequence' is distinct from p_sequence::text
 or r.envelope_json->>'writerDeviceId' is distinct from p_device::text then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 begin command:=(r.envelope_json->>'secondaryCommandId')::uuid;exception when invalid_text_representation then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end;
 select * into prior from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and writer_sequence=p_sequence;
 if prior.event_id is not null then
  if prior.event_id<>p_event or prior.payload_digest<>r.payload_sha256 or prior.secondary_command_id is distinct from command then raise exception 'TUX_MULTIDEVICE_RECEIPT_CONFLICT';end if;
  return 'REPLAY';
 end if;
 if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 if command is not null and not exists(select 1 from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=command and state='CLAIMED') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 insert into private.operations_multidevice_journal_receipts(shop_id,business_day_id,epoch,writer_sequence,event_id,payload_digest,secondary_command_id)
 values(s,p_day,p_epoch,p_sequence,p_event,r.payload_sha256,command);
 return 'RECORDED';
end $$;

create function private.tux_ops_protocol_ack_command_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_event_ids uuid[]) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; c private.operations_multidevice_commands%rowtype; ids uuid[]; known uuid[]; expected_event text;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day); w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command for update;
 if c.command_id is null or c.state not in ('CLAIMED','ACKNOWLEDGED') then raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
 if p_event_ids is null or cardinality(p_event_ids) not between 1 and 1000 or array_ndims(p_event_ids) is distinct from 1 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 select array_agg(v order by v) into ids from unnest(p_event_ids) x(v);
 select array_agg(event_id order by event_id) into known from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and secondary_command_id=p_command;
 if known is null or ids is distinct from known then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 -- A command's receipt manifest must include its one expected mutation with
 -- the authenticated worker actor, not an unrelated same-epoch receipt.
 expected_event:=case c.command_kind when 'PLACE_ORDER' then 'ORDER_PLACED' when 'READY_FOR_PICKUP' then 'ORDER_READY_FOR_PICKUP'
 when 'DISPATCH_DELIVERY' then 'ORDER_DISPATCHED' when 'MARK_DONE' then 'ORDER_MARKED_DONE' when 'UNDO_DONE' then 'ORDER_DONE_UNDONE'
 when 'CANCEL_ORDER' then 'ORDER_CANCELLED' when 'RETURN_DELIVERY' then 'DELIVERY_RETURNED' end;
 if (select count(*) from public.operations_sync_event_receipts r where r.shop_id=s and r.event_id=any(ids) and r.event_type=expected_event
     and (case when c.command_kind='PLACE_ORDER' then r.envelope_json#>>'{payload,order,operatorWorkerId}' else r.envelope_json#>>'{payload,transition,workerId}' end)=c.requester_worker_id::text)<>1
 or exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.event_id=any(ids) and r.event_type not in (expected_event,'INVENTORY_MOVEMENT_RECORDED'))
 or exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.envelope_json->>'businessDayId'=p_day::text and r.envelope_json->>'secondaryCommandId'=p_command::text and not(r.event_id=any(ids)))
 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 if c.state='ACKNOWLEDGED' then if ids is distinct from c.receipt_ids then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;return c.state;end if;
 if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 update private.operations_multidevice_commands set state='ACKNOWLEDGED',completed_at=clock_timestamp(),receipt_ids=ids where shop_id=s and business_day_id=p_day and command_id=p_command;
 return 'ACKNOWLEDGED';
end $$;

create function private.tux_ops_protocol_reject_command_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_reason text) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; c private.operations_multidevice_commands%rowtype;
begin
 if p_reason is null or p_reason not in ('VALIDATION_FAILED','STALE_ORDER_REVISION','STALE_CONFIGURATION','BUSINESS_DAY_RECOVERY_REQUIRED','STOCK_UNAVAILABLE','WORKER_NOT_AUTHORIZED') then raise exception 'TUX_MULTIDEVICE_COMMAND_INVALID';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day); w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command for update;
 if c.command_id is null then raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
 if c.state='REJECTED' then if c.rejected_reason<>p_reason then raise exception 'TUX_MULTIDEVICE_COMMAND_CONFLICT';end if;return c.state;end if;
 if c.state<>'CLAIMED' or w.state='JOURNAL_VERIFIED' then
  if c.state='ACKNOWLEDGED' then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
  raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
 -- Never hide committed but not-yet-registered evidence by rejecting the command.
 if exists(select 1 from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and secondary_command_id=p_command)
 or exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.envelope_json->>'businessDayId'=p_day::text and r.envelope_json->>'secondaryCommandId'=p_command::text)
 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 update private.operations_multidevice_commands set state='REJECTED',completed_at=clock_timestamp(),rejected_reason=p_reason where shop_id=s and business_day_id=p_day and command_id=p_command;
 return 'REJECTED';
end $$;

create function private.tux_ops_protocol_request_seal_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_seal uuid) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
begin
 if p_seal is null then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day); perform private.tux_ops_protocol_presence_v1(s,p_device,p_day,p_presence);
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day for update;
 if w.epoch is null then raise exception 'TUX_MULTIDEVICE_WRITER_STALE';end if;
 if w.state<>'OPEN' then if w.seal_id<>p_seal then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;return w.state;end if;
 update private.operations_multidevice_writer_epochs set state='SEAL_REQUESTED',seal_id=p_seal where shop_id=s and business_day_id=p_day and epoch=w.epoch;
 return 'SEAL_REQUESTED';
end $$;

-- Stable constant-size SHA256 chain. Journal rows may arrive in dependency
-- order, but proof requires every sequence from 1 through exactly highwater.
-- UTF8 framing is deterministic; fixed UUID/hash widths and ':' separators
-- distinguish every component. Cross-day, cross-epoch, empty-chain distinct.
create function private.tux_ops_protocol_journal_digest_v1(p_shop uuid,p_day uuid,p_epoch bigint,p_highwater bigint) returns text
language plpgsql stable set search_path=pg_catalog,public,private as $$
declare r record; next_seq bigint:=1; chain bytea;
begin
 if p_shop is null or p_day is null or p_epoch is null or p_highwater is null or p_highwater not between 0 and 1000000 then raise exception 'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE';end if;
 chain:=sha256(convert_to('TUX_OPS_JOURNAL_V1:'||p_shop::text||':'||p_day::text||':'||p_epoch::text,'UTF8'));
 for r in select writer_sequence,event_id,payload_digest from private.operations_multidevice_journal_receipts where shop_id=p_shop and business_day_id=p_day and epoch=p_epoch order by writer_sequence loop
  if r.writer_sequence<>next_seq or next_seq>p_highwater then raise exception 'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE';end if;
  chain:=sha256(chain||convert_to(r.writer_sequence::text||':'||r.event_id::text||':'||r.payload_digest,'UTF8'));
  next_seq:=next_seq+1;
 end loop;
 if next_seq<>p_highwater+1 then raise exception 'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE';end if;
 return encode(chain,'hex');
end $$;

create function private.tux_ops_protocol_verify_journal_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_seal uuid,p_local_fence uuid,p_highwater bigint,p_digest text) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day); w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_local_fence is null or p_seal is null or p_seal is distinct from w.seal_id or w.state not in ('SEAL_REQUESTED','JOURNAL_VERIFIED')
 or p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or p_highwater is null or p_highwater not between 0 and 1000000 then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 if w.state='JOURNAL_VERIFIED' then
  if w.local_fence_id<>p_local_fence or w.sealed_highwater<>p_highwater or w.sealed_digest<>p_digest then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 end if;
 if exists(select 1 from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and state in ('QUEUED','CLAIMED')) then raise exception 'TUX_MULTIDEVICE_COMMANDS_PENDING';end if;
 if exists(select 1 from private.operations_offline_conflicts where shop_id=s and business_day_id=p_day and status<>'RESOLVED') then raise exception 'TUX_MULTIDEVICE_CONFLICTS_PENDING';end if;
 -- Catch any day receipt not in the journal, including writes through a legacy
 -- route or a materialization whose future registry call was interrupted.
 if exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.envelope_json->>'businessDayId'=p_day::text
  and not exists(select 1 from private.operations_multidevice_journal_receipts j where j.shop_id=s and j.business_day_id=p_day and j.epoch=p_epoch and j.event_id=r.event_id and j.payload_digest=r.payload_sha256))
 then raise exception 'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE';end if;
 if private.tux_ops_protocol_journal_digest_v1(s,p_day,p_epoch,p_highwater)<>p_digest then raise exception 'TUX_MULTIDEVICE_JOURNAL_DIGEST_MISMATCH';end if;
 if w.state='JOURNAL_VERIFIED' then return w.state;end if;
 -- The future trusted primary adapter supplies the local durable fence ID.
 -- The exact server receipt proof does not independently prove laptop-local
 -- draft state or a real client-side fence. This status cannot close the day.
 update private.operations_multidevice_writer_epochs set state='JOURNAL_VERIFIED',local_fence_id=p_local_fence,sealed_highwater=p_highwater,sealed_digest=p_digest,verified_at=clock_timestamp()
 where shop_id=s and business_day_id=p_day and epoch=p_epoch;
 return 'JOURNAL_VERIFIED';
end $$;

-- Explicit deny on each function even if project defaults grant EXECUTE.
revoke all on function private.tux_ops_protocol_lock_scope_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_presence_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_writer_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_claim_writer_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_command_summary_v1(private.operations_multidevice_commands) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_enqueue_v1(uuid,uuid,uuid,uuid,uuid,text,jsonb,bigint,integer) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_claim_next_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_register_receipt_v1(uuid,uuid,uuid,bigint,bigint,uuid) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_ack_command_v1(uuid,uuid,uuid,bigint,uuid,uuid[]) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_reject_command_v1(uuid,uuid,uuid,bigint,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_request_seal_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_journal_digest_v1(uuid,uuid,bigint,bigint) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_protocol_verify_journal_v1(uuid,uuid,uuid,bigint,uuid,uuid,bigint,text) from public,anon,authenticated,service_role;
commit;
