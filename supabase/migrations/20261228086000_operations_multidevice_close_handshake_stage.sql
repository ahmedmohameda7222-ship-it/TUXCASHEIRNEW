-- Private explicit close preparation, final admission freeze, exact journal
-- verification. No reconciliation, canonical day closure or automatic takeover
-- in this migration. All existing V1 and dormant original protocol calls remain.
begin;
create table private.operations_multidevice_close_requests (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,seal_id uuid not null unique,
 requested_device_id uuid not null,requested_worker_id uuid not null,requested_presence_id uuid not null,
 state text not null check(state in ('CLOSE_PREPARING','FINAL_SEAL_REQUESTED','JOURNAL_VERIFIED','CLOSED')),
 requested_at timestamptz not null default clock_timestamp(),final_freeze_requested_at timestamptz,journal_verified_at timestamptz,
 primary key(shop_id,business_day_id,epoch),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(shop_id,requested_device_id) references public.devices(shop_id,id) on delete restrict,
 foreign key(shop_id,requested_worker_id) references public.workers(shop_id,id) on delete restrict,
 foreign key(shop_id,requested_presence_id) references private.operations_multidevice_presence(shop_id,id) on delete restrict,
 check((state='CLOSE_PREPARING' and final_freeze_requested_at is null and journal_verified_at is null)
 or (state='FINAL_SEAL_REQUESTED' and final_freeze_requested_at is not null and journal_verified_at is null)
 or (state in ('JOURNAL_VERIFIED','CLOSED') and final_freeze_requested_at is not null and journal_verified_at is not null))
);
alter table private.operations_multidevice_close_requests enable row level security;
revoke all on private.operations_multidevice_close_requests from public,anon,authenticated,service_role;

-- Registry for future authenticated mobile draft workflow. It must be wired
-- before activation; absence of a registry row never proves an unregistered
-- client's local cart is empty. Stage fixtures exercise recorded draft gates.
create table private.operations_multidevice_secondary_drafts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,device_id uuid not null,worker_id uuid not null,presence_id uuid not null,
 draft_id uuid not null,state text not null check(state in ('OPEN','RESOLVED')),created_at timestamptz not null default clock_timestamp(),resolved_at timestamptz,
 primary key(shop_id,business_day_id,draft_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(shop_id,device_id) references public.devices(shop_id,id) on delete restrict,
 foreign key(shop_id,worker_id) references public.workers(shop_id,id) on delete restrict,
 foreign key(shop_id,presence_id) references private.operations_multidevice_presence(shop_id,id) on delete restrict,
 check((state='OPEN')=(resolved_at is null)),check(resolved_at is null or resolved_at>=created_at)
);
create index operations_multidevice_open_drafts on private.operations_multidevice_secondary_drafts(shop_id,business_day_id,epoch) where state='OPEN';
alter table private.operations_multidevice_secondary_drafts enable row level security;
revoke all on private.operations_multidevice_secondary_drafts from public,anon,authenticated,service_role;

create function private.tux_ops_close_admission_fence_v1() returns trigger
language plpgsql set search_path=pg_catalog,public,private as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||new.shop_id::text,0));
 if exists(select 1 from private.operations_multidevice_close_requests r where r.shop_id=new.shop_id and r.business_day_id=new.business_day_id and r.epoch=new.epoch)
 and new.command_kind not in ('READY_FOR_PICKUP','DISPATCH_DELIVERY','MARK_DONE','CANCEL_ORDER','RETURN_DELIVERY')
 then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 return new;
end $$;
create trigger operations_multidevice_close_admission_fence before insert on private.operations_multidevice_commands
for each row execute function private.tux_ops_close_admission_fence_v1();

create function private.tux_ops_close_draft_fence_v1() returns trigger
language plpgsql set search_path=pg_catalog,public,private as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||new.shop_id::text,0));
 if tg_op='UPDATE' and (new.shop_id<>old.shop_id or new.business_day_id<>old.business_day_id or new.epoch<>old.epoch
 or new.device_id<>old.device_id or new.worker_id<>old.worker_id or new.presence_id<>old.presence_id or new.draft_id<>old.draft_id
 or old.state='RESOLVED' or new.created_at<>old.created_at) then raise exception 'TUX_MULTIDEVICE_DRAFT_IMMUTABLE';end if;
 if new.state='OPEN' and exists(select 1 from private.operations_multidevice_close_requests r where r.shop_id=new.shop_id and r.business_day_id=new.business_day_id and r.epoch=new.epoch)
 then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 return new;
end $$;
create trigger operations_multidevice_close_draft_fence before insert or update on private.operations_multidevice_secondary_drafts
for each row execute function private.tux_ops_close_draft_fence_v1();

create function private.tux_ops_close_snapshot_v1(p_shop uuid,p_day uuid,p_epoch bigint,p_seal uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare r private.operations_multidevice_close_requests%rowtype; started timestamptz;
begin
 select * into r from private.operations_multidevice_close_requests where shop_id=p_shop and business_day_id=p_day and epoch=p_epoch and seal_id=p_seal for share;
 if r.seal_id is null then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 select started_at into started from public.business_days where shop_id=p_shop and id=p_day;
 return jsonb_build_object('businessDayId',p_day,'epoch',p_epoch,'sealId',p_seal,'state',r.state,
 'activeOrderCount',(select count(*) from public.orders where shop_id=p_shop and business_day_id=p_day and status='ACTIVE'),
 'pendingCommandCount',(select count(*) from private.operations_multidevice_commands where shop_id=p_shop and business_day_id=p_day and epoch=p_epoch and state in ('QUEUED','CLAIMED')),
 'registeredDraftCount',(select count(*) from private.operations_multidevice_secondary_drafts where shop_id=p_shop and business_day_id=p_day and epoch=p_epoch and state='OPEN'),
 'conflictCount',(select count(*) from private.operations_offline_conflicts where shop_id=p_shop and business_day_id=p_day and status<>'RESOLVED'),
 'requiresPreviousDayClose',private.business_day_requires_recovery_v1(started,clock_timestamp()),
 'primaryProofReceived',r.journal_verified_at is not null);
end $$;

create function private.tux_ops_close_require_ready_v1(p_shop uuid,p_day uuid,p_epoch bigint,p_seal uuid) returns void
language plpgsql set search_path=pg_catalog,public,private as $$
declare status jsonb;
begin
 status:=private.tux_ops_close_snapshot_v1(p_shop,p_day,p_epoch,p_seal);
 if (status->>'activeOrderCount')::bigint<>0 or (status->>'pendingCommandCount')::bigint<>0
 or (status->>'registeredDraftCount')::bigint<>0 or (status->>'conflictCount')::bigint<>0
 then raise exception 'TUX_MULTIDEVICE_CLOSE_NOT_READY';end if;
end $$;

create function private.tux_ops_close_prepare_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_seal uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; w private.operations_multidevice_writer_epochs%rowtype; r private.operations_multidevice_close_requests%rowtype;
begin
 if p_seal is null then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 select * into w from private.operations_multidevice_writer_epochs where shop_id=p.shop_id and business_day_id=p_day for update;
 if w.epoch is null then raise exception 'TUX_MULTIDEVICE_WRITER_STALE';end if;
 select * into r from private.operations_multidevice_close_requests where shop_id=p.shop_id and business_day_id=p_day and epoch=w.epoch for update;
 if r.seal_id is not null then
  if r.seal_id<>p_seal then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
  return private.tux_ops_close_snapshot_v1(p.shop_id,p_day,w.epoch,p_seal);
 end if;
 if w.state<>'OPEN' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 insert into private.operations_multidevice_close_requests(shop_id,business_day_id,epoch,seal_id,requested_device_id,requested_worker_id,requested_presence_id,state)
 values(p.shop_id,p_day,w.epoch,p_seal,p_device,p.worker_id,p_presence,'CLOSE_PREPARING');
 return private.tux_ops_close_snapshot_v1(p.shop_id,p_day,w.epoch,p_seal);
end $$;

create function private.tux_ops_close_status_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_seal uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; v_epoch bigint;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 select epoch into v_epoch from private.operations_multidevice_close_requests where shop_id=p.shop_id and business_day_id=p_day and seal_id=p_seal;
 if v_epoch is null then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 return private.tux_ops_close_snapshot_v1(p.shop_id,p_day,v_epoch,p_seal);
end $$;

create function private.tux_ops_primary_close_status_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; v_seal uuid;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select seal_id into v_seal from private.operations_multidevice_close_requests where shop_id=s and business_day_id=p_day and epoch=w.epoch;
 if v_seal is null then return null;end if;
 return private.tux_ops_close_snapshot_v1(s,p_day,p_epoch,v_seal);
end $$;

create function private.tux_ops_close_final_freeze_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_seal uuid) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; r private.operations_multidevice_close_requests%rowtype;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into r from private.operations_multidevice_close_requests where shop_id=s and business_day_id=p_day and epoch=p_epoch and seal_id=p_seal for update;
 if r.seal_id is null then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 if r.state in ('FINAL_SEAL_REQUESTED','JOURNAL_VERIFIED') and w.seal_id=p_seal then return r.state;end if;
 if r.state<>'CLOSE_PREPARING' or w.state<>'OPEN' then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 perform private.tux_ops_close_require_ready_v1(s,p_day,p_epoch,p_seal);
 -- Now stop new secondary admissions. Primary retains local preparation
 -- until its own exact journal/draft proof can safely be fenced and synced.
 update private.operations_multidevice_writer_epochs set state='SEAL_REQUESTED',seal_id=p_seal where shop_id=s and business_day_id=p_day and epoch=p_epoch;
 update private.operations_multidevice_close_requests set state='FINAL_SEAL_REQUESTED',final_freeze_requested_at=clock_timestamp() where shop_id=s and business_day_id=p_day and epoch=p_epoch;
 return 'FINAL_SEAL_REQUESTED';
end $$;

create function private.tux_ops_close_verify_journal_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_seal uuid,p_fence uuid,p_highwater bigint,p_digest text,p_drafts_resolved boolean) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype; r private.operations_multidevice_close_requests%rowtype;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into r from private.operations_multidevice_close_requests where shop_id=s and business_day_id=p_day and epoch=p_epoch and seal_id=p_seal for update;
 if r.seal_id is null or r.state not in ('FINAL_SEAL_REQUESTED','JOURNAL_VERIFIED') then raise exception 'TUX_MULTIDEVICE_SEAL_CONFLICT';end if;
 -- This attestation is only from the future authenticated strict local
 -- fence adapter, never a renderer or timeout/heartbeat guess.
 if p_drafts_resolved is distinct from true then raise exception 'TUX_MULTIDEVICE_CLOSE_DRAFT_PROOF_REQUIRED';end if;
 perform private.tux_ops_close_require_ready_v1(s,p_day,p_epoch,p_seal);
 perform private.tux_ops_protocol_verify_journal_v1(p_auth,p_device,p_day,p_epoch,p_seal,p_fence,p_highwater,p_digest);
 if r.state='FINAL_SEAL_REQUESTED' then update private.operations_multidevice_close_requests set state='JOURNAL_VERIFIED',journal_verified_at=clock_timestamp()
 where shop_id=s and business_day_id=p_day and epoch=p_epoch;end if;
 return 'JOURNAL_VERIFIED';
end $$;

revoke all on function private.tux_ops_close_admission_fence_v1(),private.tux_ops_close_draft_fence_v1(),
 private.tux_ops_close_snapshot_v1(uuid,uuid,bigint,uuid),private.tux_ops_close_require_ready_v1(uuid,uuid,bigint,uuid),
 private.tux_ops_close_prepare_v1(uuid,uuid,uuid,uuid,text,uuid),private.tux_ops_close_status_v1(uuid,uuid,uuid,uuid,text,uuid),
 private.tux_ops_primary_close_status_v1(uuid,uuid,uuid,bigint),private.tux_ops_close_final_freeze_v1(uuid,uuid,uuid,bigint,uuid),
 private.tux_ops_close_verify_journal_v1(uuid,uuid,uuid,bigint,uuid,uuid,bigint,text,boolean)
 from public,anon,authenticated,service_role;
commit;
