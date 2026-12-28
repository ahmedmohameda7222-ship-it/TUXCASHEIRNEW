-- Typed private attendance transport. Existing canonical session may be shared;
-- new wage periods and actual shift ending/switch require future atomic writer
-- command handlers. No existing gateway/core alterations or runtime grants.
begin;
create function private.tux_ops_managed_attendance_admit_existing_v1(p_auth uuid,p_device uuid,p_day uuid,p_worker uuid,p_credential text,p_presence uuid,p_proof text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;a private.operations_multidevice_attendance%rowtype;e private.operations_multidevice_writer_epochs%rowtype;credential text;day public.business_days%rowtype;recovery boolean;result jsonb;
begin
 if p_worker is null or p_presence is null or p_credential is null or p_credential!~'^[0-9a-f]{64}$' or p_proof is null or p_proof!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
 -- Gate + shop advisory lock are held through canonical attendance attach.
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,null);
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select * into e from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day for update;
 select * into day from public.business_days where shop_id=s and id=p_day for update;
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=s and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 if e.epoch is null or e.retired_at is not null then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 recovery:=e.state<>'OPEN' or private.business_day_requires_recovery_v1(day.started_at,clock_timestamp());
 select * into a from private.operations_multidevice_attendance where shop_id=s and business_day_id=p_day and worker_id=p_worker for update;
 if a.worker_session_id is null then
  if exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=p_worker) then return jsonb_build_object('state','ATTENDANCE_REVIEW_REQUIRED');end if;
  -- No new payroll session may be inserted by a secondary PIN login alone.
  return jsonb_build_object('state',case when recovery then 'RECOVERY_AUTH_REQUIRED' else 'PRIMARY_TRANSITION_REQUIRED' end,'workerId',p_worker,'businessDayId',p_day,'writerEpoch',e.epoch);
 end if;
 if (select count(*) from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=p_worker)<>1 or not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=p_worker and id=a.worker_session_id and ended_at is null) then return jsonb_build_object('state','ATTENDANCE_REVIEW_REQUIRED');end if;
 -- A fresh PIN may not silently replace another live operator on the same
 -- device or duplicate a live presence. Exact lost-response retry is allowed.
 if exists(select 1 from private.operations_multidevice_presence where shop_id=s and business_day_id=p_day and device_id=p_device and id<>p_presence and revoked_at is null and expires_at>clock_timestamp()) then return jsonb_build_object('state','PRESENCE_SWITCH_REQUIRED');end if;
 result:=private.tux_ops_presence_pin_login_v1(p_auth,p_device,p_day,p_worker,p_credential,p_presence,p_proof);
 if result->>'workerSessionId' is distinct from a.worker_session_id::text then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_RECOVERY_REQUIRED';end if;
 return result||jsonb_build_object('state',case when recovery then 'RECOVERY_ONLY' else 'ATTACH_EXISTING' end,'workerId',p_worker,'businessDayId',p_day,'writerEpoch',e.epoch);
end $$;
-- Explicit device disconnect only. This never updates wage/attendance rows.
create function private.tux_ops_managed_attendance_disconnect_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;result text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,null);
 result:=private.tux_ops_presence_disconnect_v1(p_auth,p_device,p_day,p_presence,p_proof);
 if result<>'DISCONNECTED' then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
 return jsonb_build_object('state','DISCONNECT_ONLY','presenceId',p_presence,'businessDayId',p_day);
end $$;
-- Plan a verified explicit End Shift or Switch; never mutate attendance here.
-- Caller must supply fresh verified target PIN digest only for SWITCH_WORKER.
create function private.tux_ops_managed_attendance_transition_plan_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_action text,p_target_worker uuid,p_target_credential text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;p private.operations_multidevice_presence%rowtype;a private.operations_multidevice_attendance%rowtype;e private.operations_multidevice_writer_epochs%rowtype;day public.business_days%rowtype;credential text;target uuid;target_session uuid;disposition text;
begin
 if p_action is null or p_action not in ('END_SHIFT','SWITCH_WORKER') or (p_action='END_SHIFT' and (p_target_worker is not null or p_target_credential is not null)) or (p_action='SWITCH_WORKER' and (p_target_worker is null or p_target_credential is null or p_target_credential!~'^[0-9a-f]{64}$')) then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_ACTION_INVALID';end if;
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,null);
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 select * into day from public.business_days where shop_id=s and id=p_day for update;
 select * into e from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day for update;
 if e.state is distinct from 'OPEN' or private.business_day_requires_recovery_v1(day.started_at,clock_timestamp()) then return jsonb_build_object('state','END_DAY_REQUIRED');end if;
 target:=case when p_action='END_SHIFT' then p.worker_id else p_target_worker end;
 if p_action='SWITCH_WORKER' then
  select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=s and id=target and active for share;
  if credential is distinct from p_target_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
  if target=p.worker_id then return jsonb_build_object('state','ATTACH_EXISTING','workerId',target,'workerSessionId',p.worker_session_id);end if;
  select * into a from private.operations_multidevice_attendance where shop_id=s and business_day_id=p_day and worker_id=target for update;
  target_session:=a.worker_session_id;
  if (target_session is null and exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=target)) or (target_session is not null and ((select count(*) from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=target)<>1 or not exists(select 1 from public.worker_sessions where id=target_session and shop_id=s and business_day_id=p_day and worker_id=target and ended_at is null))) then return jsonb_build_object('state','ATTENDANCE_REVIEW_REQUIRED');end if;
 else target_session:=p.worker_session_id;end if;
 if exists(select 1 from private.operations_multidevice_presence where shop_id=s and business_day_id=p_day and worker_session_id=p.worker_session_id and id<>p.id and revoked_at is null and expires_at>clock_timestamp()) then
  if p_action='END_SHIFT' then return jsonb_build_object('state','DISCONNECT_ONLY','presenceId',p.id);end if;disposition:='PRESERVE';
 elsif exists(select 1 from private.operations_multidevice_presence where shop_id=s and business_day_id=p_day and worker_session_id=p.worker_session_id and id<>p.id and revoked_at is null) then return jsonb_build_object('state','WAIT_FOR_PRESENCE_CONFIRMATION');
 elsif exists(select 1 from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and requester_worker_id=p.worker_id and state in ('QUEUED','CLAIMED')) or exists(select 1 from private.operations_multidevice_secondary_drafts where shop_id=s and business_day_id=p_day and worker_id=p.worker_id and state='OPEN') then return jsonb_build_object('state','WAIT_FOR_COMMAND_DRAIN');
 else disposition:='END_SHIFT';end if;
 if p_action='END_SHIFT' and not exists(select 1 from private.operations_multidevice_presence pr join public.worker_sessions ws on ws.id=pr.worker_session_id and ws.shop_id=pr.shop_id and ws.business_day_id=pr.business_day_id where pr.shop_id=s and pr.business_day_id=p_day and pr.worker_id<>p.worker_id and pr.revoked_at is null and pr.expires_at>clock_timestamp() and ws.ended_at is null) then return jsonb_build_object('state','END_DAY_REQUIRED');end if;
 return jsonb_build_object('state','PRIMARY_TRANSITION_REQUIRED','kind',p_action,'shopId',s,'businessDayId',p_day,'writerEpoch',e.epoch,'workerId',target,'workerSessionId',target_session,'previousPresenceId',p.id,'previousWorkerSessionId',p.worker_session_id,'previousDisposition',disposition);
end $$;
revoke all on function private.tux_ops_managed_attendance_admit_existing_v1(uuid,uuid,uuid,uuid,text,uuid,text),private.tux_ops_managed_attendance_disconnect_v1(uuid,uuid,uuid,uuid,text),private.tux_ops_managed_attendance_transition_plan_v1(uuid,uuid,uuid,uuid,text,text,uuid,text) from public,anon,authenticated,service_role;
-- A never-active prepared opening can be explicitly reconciled after the Cairo
-- cutoff with exact zero local journal proof. No presence or wage is invented.
-- Private context rows are transaction-local in effect; no client GUC can forge
-- this authorization. They never survive success or rollback.
create table private.operations_multidevice_prepared_recovery_context (
 xid xid8 primary key,shop_id uuid not null,business_day_id uuid not null,activation_id uuid not null,worker_id uuid not null,reconciliation_id uuid not null,ended_at timestamptz not null,close_key text not null
);
alter table private.operations_multidevice_prepared_recovery_context enable row level security;
revoke all on private.operations_multidevice_prepared_recovery_context from public,anon,authenticated,service_role;
create table private.operations_multidevice_prepared_recovery_outcomes (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,activation_id uuid not null unique,device_id uuid not null,worker_id uuid not null,
 command_id uuid not null unique,seal_id uuid not null unique,local_fence_id uuid not null unique,genesis_digest text not null check(genesis_digest~'^[0-9a-f]{64}$'),
 preview_digest text not null check(preview_digest~'^[0-9a-f]{64}$'),counts_digest text not null check(counts_digest~'^[0-9a-f]{64}$'),reconciliation_id uuid not null unique references public.reconciliations(id),outcome jsonb not null,
 primary key(shop_id,business_day_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_prepared_recovery_outcomes enable row level security;
revoke all on private.operations_multidevice_prepared_recovery_outcomes from public,anon,authenticated,service_role;
create trigger immutable_prepared_recovery_outcome before update or delete on private.operations_multidevice_prepared_recovery_outcomes for each row execute function private.prevent_finance_movement_mutation_v1();
-- Preserve exact 102 initial attendance allowance unchanged; only add scoped
-- reconciliation INSERT and OPEN->CLOSED UPDATE for the private finalizer.
create or replace function private.tux_ops_prepared_day_write_fence_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare olds uuid;news uuid;expected text;ctx private.operations_multidevice_prepared_recovery_context%rowtype;
begin
 if tg_op<>'INSERT' then olds:=(to_jsonb(old)->>tg_argv[0])::uuid;end if;
 if tg_op<>'DELETE' then news:=(to_jsonb(new)->>tg_argv[0])::uuid;end if;
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id in (olds,news)) then
  if tg_table_schema='public' and tg_table_name='worker_sessions' and tg_op='INSERT' then
   expected:=jsonb_build_object('shopId',new.shop_id,'dayId',new.business_day_id,'workerId',new.worker_id,'sessionId',new.id,'deviceId',new.device_id,'startedAt',new.started_at)::text;
   if current_setting('tux.prepared_initial_attendance_context',true) is not distinct from expected and new.ended_at is null then return new;end if;
  end if;
  if tg_table_schema='public' and ((tg_table_name='reconciliations' and tg_op='INSERT') or (tg_table_name='business_days' and tg_op='UPDATE')) then
   select * into ctx from private.operations_multidevice_prepared_recovery_context where xid=pg_current_xact_id() and shop_id=new.shop_id and business_day_id=news;
   if ctx.xid is not null and exists(select 1 from private.operations_multidevice_open_intents where shop_id=ctx.shop_id and business_day_id=ctx.business_day_id and activation_id=ctx.activation_id) then
    if tg_table_name='reconciliations' then
     if new.id=ctx.reconciliation_id and new.created_by_worker_id=ctx.worker_id and new.created_at=ctx.ended_at then return new;end if;
    elsif tg_table_name='business_days' then
     if old.id=new.id and old.shop_id=new.shop_id and old.status='OPEN' and new.status='CLOSED' and new.ended_at=ctx.ended_at and new.ended_by_worker_id=ctx.worker_id and new.close_idempotency_key=ctx.close_key and old.last_allocated_display_order_no=0 and (to_jsonb(new)-array['status','ended_at','ended_by_worker_id','close_idempotency_key'])=(to_jsonb(old)-array['status','ended_at','ended_by_worker_id','close_idempotency_key']) and exists(select 1 from public.reconciliations where id=ctx.reconciliation_id and shop_id=ctx.shop_id and business_day_id=ctx.business_day_id and created_by_worker_id=ctx.worker_id and created_at=ctx.ended_at) then return new;end if;
    end if;
   end if;
  end if;
  raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';
 end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;
create function private.tux_ops_finalize_prepared_empty_recovery_v1(p_auth uuid,p_device uuid,p_day uuid,p_activation uuid,p_worker uuid,p_credential text,p_command uuid,p_preview text,p_seal uuid,p_local_fence uuid,p_highwater bigint,p_digest text,p_drafts_resolved boolean,p_counts jsonb) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;o private.operations_multidevice_prepared_recovery_outcomes%rowtype;v_preview jsonb;credential text;counts_digest text;method jsonb;cnt jsonb;actual bigint;reason text;stamp timestamptz;rec uuid:=gen_random_uuid();close_key text;lines jsonb;result jsonb;epoch_id bigint;
begin
 if p_command is null or p_seal is null or p_local_fence is null or p_highwater is distinct from 0 or p_drafts_resolved is distinct from true or p_digest is null or p_digest!~'^[a-f0-9]{64}$' or p_preview is null or p_preview!~'^[a-f0-9]{64}$' or p_credential is null or p_credential!~'^[a-f0-9]{64}$' or jsonb_typeof(p_counts) is distinct from 'array' or jsonb_array_length(p_counts)>100 or octet_length(p_counts::text)>32768 then raise exception 'TUX_MULTIDEVICE_PREPARED_RECOVERY_INVALID';end if;
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=b.shop_id and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 counts_digest:=encode(sha256(convert_to(p_counts::text,'UTF8')),'hex');
 select * into o from private.operations_multidevice_prepared_recovery_outcomes where shop_id=b.shop_id and business_day_id=p_day;
 if o.command_id is not null then
  if o.command_id<>p_command or o.activation_id<>p_activation or o.device_id<>p_device or o.worker_id<>p_worker or o.seal_id<>p_seal or o.local_fence_id<>p_local_fence or o.genesis_digest<>p_digest or o.preview_digest<>p_preview or o.counts_digest<>counts_digest then raise exception 'TUX_MULTIDEVICE_PREPARED_RECOVERY_REPLAY_CONFLICT';end if;
  return o.outcome;
 end if;
 v_preview:=private.tux_ops_read_prepared_recovery_v1(p_auth,p_device,p_activation,p_day);
 if v_preview->>'state'<>'PREPARED_EMPTY_RECONCILIATION_REQUIRED' then raise exception 'TUX_MULTIDEVICE_PREPARED_RECOVERY_NOT_EMPTY';end if;
 if v_preview->>'fingerprint' is distinct from p_preview or v_preview->>'genesisDigest' is distinct from p_digest then raise exception 'TUX_MULTIDEVICE_PREPARED_RECOVERY_STALE';end if;
 epoch_id:=(v_preview->>'writerEpoch')::bigint;
 if jsonb_array_length(v_preview->'methods')<>jsonb_array_length(p_counts) then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
 stamp:=clock_timestamp();close_key:='multidevice-prepared-recovery:'||p_command::text;
 insert into private.operations_multidevice_prepared_recovery_context(xid,shop_id,business_day_id,activation_id,worker_id,reconciliation_id,ended_at,close_key) values(pg_current_xact_id(),b.shop_id,p_day,p_activation,p_worker,rec,stamp,close_key);
 insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at) values(rec,b.shop_id,p_day,p_worker,stamp);
 for method in select value from jsonb_array_elements(v_preview->'methods') loop
  if (select count(*) from jsonb_array_elements(p_counts) y where y->>'paymentMethodId'=method->>'paymentMethodId')<>1 then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
  select value into cnt from jsonb_array_elements(p_counts) where value->>'paymentMethodId'=method->>'paymentMethodId';
  if jsonb_typeof(cnt) is distinct from 'object' or jsonb_typeof(cnt->'actualMinor') is distinct from 'number' or (cnt->>'actualMinor')!~'^[0-9]{1,15}$' or exists(select 1 from jsonb_object_keys(cnt) k where k not in ('paymentMethodId','actualMinor','varianceReason')) or (cnt?'varianceReason' and jsonb_typeof(cnt->'varianceReason') not in ('string','null')) then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
  actual:=(cnt->>'actualMinor')::bigint;reason:=nullif(btrim(cnt->>'varianceReason'),'');
  if length(coalesce(reason,''))>500 or (actual<>0 and reason is null) then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
  if actual<>0 and exists(select 1 from public.admin_reason_codes rc join public.business_shops bs on bs.business_id=rc.business_id and bs.shop_id=b.shop_id where rc.family='CASH_VARIANCE' and rc.active and (rc.shop_id is null or rc.shop_id=b.shop_id)) then raise exception 'TUX_MULTIDEVICE_CLOSE_REASON_CODE_REQUIRED';end if;
  insert into public.reconciliation_lines(id,shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor,variance_reason) values(gen_random_uuid(),b.shop_id,rec,(method->>'paymentMethodId')::uuid,method->>'label',method->>'logicType',0,actual,actual,reason);
 end loop;
 perform private.assert_tux_business_day_financial_snapshot_v1(b.shop_id,p_day);
 -- No worker_sessions write: this was proven never to have attendance.
 update public.business_days set status='CLOSED',ended_at=stamp,ended_by_worker_id=p_worker,close_idempotency_key=close_key where shop_id=b.shop_id and id=p_day and status='OPEN';
 if not found then raise exception 'TUX_MULTIDEVICE_DAY_NOT_OPEN';end if;
 update private.operations_multidevice_writer_epochs set state='JOURNAL_VERIFIED',seal_id=p_seal,local_fence_id=p_local_fence,sealed_highwater=0,sealed_digest=p_digest,verified_at=stamp,retired_at=stamp where shop_id=b.shop_id and business_day_id=p_day and epoch=epoch_id and activation_id=p_activation and state='OPEN' and retired_at is null;
 if not found then raise exception 'TUX_MULTIDEVICE_PREPARED_RECOVERY_STALE';end if;
 delete from private.operations_multidevice_prepared_recovery_context where xid=pg_current_xact_id();
 select jsonb_agg(jsonb_build_object('paymentMethod',jsonb_build_object('id',payment_method_id,'label',payment_method_label_snapshot,'logicType',logic_type_snapshot),'expectedMinor',expected_minor,'actualMinor',actual_minor,'differenceMinor',difference_minor,'varianceReason',variance_reason) order by payment_method_id) into lines from public.reconciliation_lines where shop_id=b.shop_id and reconciliation_id=rec;
 result:=jsonb_build_object('state','CLOSED','shopId',b.shop_id,'businessDayId',p_day,'writerDeviceId',p_device,'writerEpoch',epoch_id,'activationId',p_activation,'sealId',p_seal,'localFenceId',p_local_fence,'highwater',0,'journalDigest',p_digest,'endedAt',stamp,'endedByWorkerId',p_worker,'lastAllocatedDisplayOrderNo',0,'reconciliation',jsonb_build_object('id',rec,'shopId',b.shop_id,'businessDayId',p_day,'createdByWorkerId',p_worker,'createdAt',stamp,'lines',lines),'sessions','[]'::jsonb);
 insert into private.operations_multidevice_prepared_recovery_outcomes(shop_id,business_day_id,epoch,activation_id,device_id,worker_id,command_id,seal_id,local_fence_id,genesis_digest,preview_digest,counts_digest,reconciliation_id,outcome) values(b.shop_id,p_day,epoch_id,p_activation,p_device,p_worker,p_command,p_seal,p_local_fence,p_digest,p_preview,counts_digest,rec,result);
 return result;
end $$;
create function private.tux_ops_prepared_final_close_outcome_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;o private.operations_multidevice_prepared_recovery_outcomes%rowtype;w private.operations_multidevice_writer_epochs%rowtype;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into w from private.operations_multidevice_writer_epochs where shop_id=b.shop_id and business_day_id=p_day and epoch=p_epoch and writer_device_id=p_device for share;
 if w.epoch is null then raise exception 'TUX_MULTIDEVICE_WRITER_STALE';end if;
 select * into o from private.operations_multidevice_prepared_recovery_outcomes where shop_id=b.shop_id and business_day_id=p_day and epoch=p_epoch;
 if o.command_id is null then return null;end if;
 if w.state<>'JOURNAL_VERIFIED' or w.retired_at is null or w.sealed_highwater<>0 or w.seal_id<>o.seal_id or w.local_fence_id<>o.local_fence_id or w.sealed_digest<>o.genesis_digest or private.tux_ops_protocol_journal_digest_v1(b.shop_id,p_day,p_epoch,0)<>o.genesis_digest or not exists(select 1 from public.business_days where shop_id=b.shop_id and id=p_day and status='CLOSED' and ended_by_worker_id=o.worker_id and ended_at=(o.outcome->>'endedAt')::timestamptz) or not exists(select 1 from public.reconciliations where id=o.reconciliation_id and shop_id=b.shop_id and business_day_id=p_day and created_by_worker_id=o.worker_id) or exists(select 1 from public.worker_sessions where shop_id=b.shop_id and business_day_id=p_day) then raise exception 'TUX_MULTIDEVICE_CLOSE_OUTCOME_INCOMPLETE';end if;
 return o.outcome;
end $$;
revoke all on function private.tux_ops_finalize_prepared_empty_recovery_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,text,uuid,uuid,bigint,text,boolean,jsonb),private.tux_ops_prepared_final_close_outcome_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
commit;
