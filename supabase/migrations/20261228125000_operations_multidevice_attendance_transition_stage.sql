-- Disabled private primary attendance transition. Canonical wage periods are
-- one per worker/day; separate device presence never creates another wage.
-- No exposed RPC, no rollout activation or legacy permission expansion.
begin;
create table private.operations_multidevice_attendance_transition_context (
 xid xid8 primary key, shop_id uuid not null, business_day_id uuid not null, epoch bigint not null,
 device_id uuid not null, command_id uuid not null, transition_at timestamptz not null,
 end_session_id uuid, end_worker_id uuid, start_session_id uuid, start_worker_id uuid,
 check((end_session_id is null)=(end_worker_id is null)), check((start_session_id is null)=(start_worker_id is null))
);
alter table private.operations_multidevice_attendance_transition_context enable row level security;
revoke all on private.operations_multidevice_attendance_transition_context from public,anon,authenticated,service_role;
create table private.operations_multidevice_attendance_transition_outcomes (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,device_id uuid not null,
 command_id uuid not null,request_digest text not null check(request_digest~'^[0-9a-f]{64}$'),local_fence_id uuid not null unique,
 outcome jsonb not null,primary key(shop_id,command_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_attendance_transition_outcomes enable row level security;
revoke all on private.operations_multidevice_attendance_transition_outcomes from public,anon,authenticated,service_role;
create trigger immutable_attendance_transition_outcome before update or delete on private.operations_multidevice_attendance_transition_outcomes for each row execute function private.prevent_finance_movement_mutation_v1();
create trigger tux_command_identity_attendance_transition before insert on private.operations_multidevice_attendance_transition_outcomes for each row execute function private.tux_ops_register_command_identity_v1('ATTENDANCE_TRANSITION');
create or replace function private.tux_ops_prepared_day_write_fence_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare olds uuid;news uuid;expected text;ctx private.operations_multidevice_prepared_recovery_context%rowtype;ac private.operations_multidevice_active_write_context%rowtype;wire jsonb;purchase jsonb;att private.operations_multidevice_attendance_transition_context%rowtype;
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
  if tg_table_schema='public' and tg_table_name='worker_sessions' and tg_op in ('INSERT','UPDATE') then
   select * into att from private.operations_multidevice_attendance_transition_context where xid=pg_current_xact_id() and shop_id=new.shop_id and business_day_id=news;
   if att.xid is not null and exists(select 1 from private.operations_multidevice_activation_outcomes a join private.operations_multidevice_gateway_capabilities cap on cap.shop_id=a.shop_id and cap.business_day_id=a.business_day_id and cap.epoch=a.epoch where a.shop_id=att.shop_id and a.business_day_id=att.business_day_id and a.epoch=att.epoch and a.device_id=att.device_id and cap.revoked_at is null) then
    if tg_op='INSERT' and new.id=att.start_session_id and new.worker_id=att.start_worker_id and new.device_id=att.device_id and new.started_at=att.transition_at and new.ended_at is null then return new;end if;
    if tg_op='UPDATE' and old.id=att.end_session_id and old.worker_id=att.end_worker_id and old.ended_at is null and new.ended_at=att.transition_at and new.ended_at>=old.started_at and (to_jsonb(new)-'ended_at')=(to_jsonb(old)-'ended_at') then return new;end if;
   end if;
  end if;
  -- Activated prepared days accept only an exact transaction-scoped typed
  -- materialization or sealed close. No generic legacy/owner bypass.
  select * into ac from private.operations_multidevice_active_write_context where xid=pg_current_xact_id() and business_day_id=coalesce(news,olds);
  if ac.xid is not null and tg_op<>'DELETE' and (olds is null or olds=news) and exists(select 1 from private.operations_multidevice_activation_outcomes a join private.operations_multidevice_gateway_capabilities cap on cap.shop_id=a.shop_id and cap.business_day_id=a.business_day_id and cap.epoch=a.epoch where a.shop_id=ac.shop_id and a.business_day_id=ac.business_day_id and a.epoch=ac.epoch and cap.revoked_at is null) then
   if ac.event_id is not null and tg_table_schema='public' and to_jsonb(new)->>'shop_id'=ac.shop_id::text and tg_table_name in ('orders','expenses','inventory_movements','business_days') then
    wire:=nullif(current_setting('tux.managed_receipt_context',true),'')::jsonb;
    if wire is not null and wire->>'shopId'=ac.shop_id::text and wire->>'dayId'=ac.business_day_id::text and wire->>'epoch'=ac.epoch::text and wire->>'deviceId'=ac.device_id::text and wire->>'eventId'=ac.event_id::text and wire->>'digest'=ac.payload_digest then
     if tg_table_name<>'business_days' then return new;
     elsif tg_op='UPDATE' and old.status='OPEN' and new.status='OPEN' and old.id=new.id and old.shop_id=new.shop_id and new.last_allocated_display_order_no between old.last_allocated_display_order_no and old.last_allocated_display_order_no+1 and (to_jsonb(new)-'last_allocated_display_order_no')=(to_jsonb(old)-'last_allocated_display_order_no') then return new;end if;
    end if;
   elsif ac.action='RECORD_PRIMARY_PURCHASE' and tg_op='INSERT' then
    purchase:=nullif(current_setting('tux.managed_purchase_context',true),'')::jsonb;
    if purchase is not null and purchase->>'shopId'=ac.shop_id::text and purchase->>'dayId'=ac.business_day_id::text and purchase->>'epoch'=ac.epoch::text and purchase->>'deviceId'=ac.device_id::text and purchase->>'workerId'=ac.worker_id::text and purchase->>'commandId'=ac.command_id::text then
     if tg_table_schema='public' and tg_table_name='inventory_movements' then
      if new.shop_id=ac.shop_id and new.worker_id=ac.worker_id and new.command_id::text=ac.command_id::text and new.movement_type='PURCHASE_RECEIPT' and new.reserved_delta_micros=0 and new.quantity_delta_micros>0 then return new;end if;
     elsif tg_table_schema='private' and tg_table_name='direct_purchase_payments' then
      if new.actor_worker_id=ac.worker_id and new.amount_minor>0 and new.reverses_id is null and new.return_id is null and exists(select 1 from private.direct_purchases p where p.id=new.purchase_id and p.shop_id=ac.shop_id and p.actor_worker_id=ac.worker_id) then return new;end if;
     end if;
    end if;
   elsif ac.action='CLOSE_FINALIZE' and tg_table_schema='public' and to_jsonb(new)->>'shop_id'=ac.shop_id::text and exists(select 1 from private.operations_multidevice_writer_epochs w where w.shop_id=ac.shop_id and w.business_day_id=ac.business_day_id and w.epoch=ac.epoch and w.state='JOURNAL_VERIFIED' and w.seal_id=ac.seal_id) then
    if tg_table_name='reconciliations' and tg_op='INSERT' then
     if new.created_by_worker_id=ac.worker_id then return new;end if;
    elsif tg_table_name='worker_sessions' and tg_op='UPDATE' then
     if old.ended_at is null and new.ended_at is not null and new.ended_at>=old.started_at and (to_jsonb(new)-'ended_at')=(to_jsonb(old)-'ended_at') then return new;end if;
    elsif tg_table_name='business_days' and tg_op='UPDATE' then
     if old.status='OPEN' and new.status='CLOSED' and new.ended_at is not null and new.ended_by_worker_id=ac.worker_id and new.close_idempotency_key='multidevice-close:'||ac.command_id::text and (to_jsonb(new)-array['status','ended_at','ended_by_worker_id','close_idempotency_key'])=(to_jsonb(old)-array['status','ended_at','ended_by_worker_id','close_idempotency_key']) then return new;end if;
    end if;
   end if;
  end if;
  raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';
 end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;

-- Main BFF verifies fresh PIN for each named actor and forwards only credential
-- digests. The opaque presence proof digest is already verified within scope.
-- p_input includes exact local barrier identity + full current journal proof.
create function private.tux_ops_primary_attendance_transition_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_input jsonb,p_current_credential text,p_target_credential text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;b private.operations_multidevice_primary_bindings%rowtype;e private.operations_multidevice_writer_epochs%rowtype;day public.business_days%rowtype;old private.operations_multidevice_attendance_transition_outcomes%rowtype;p private.operations_multidevice_presence%rowtype;prev public.worker_sessions%rowtype;next public.worker_sessions%rowtype;a private.operations_multidevice_attendance%rowtype;plan jsonb;result jsonb;kind text;c uuid;f uuid;prev_p uuid;prev_w uuid;prev_s uuid;target uuid;next_p uuid;prev_proof text;next_proof text;hw bigint;jd text;h text;credential text;stamp timestamptz;disposition text;rejected text;new_session uuid;expires timestamptz;
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>8192 or not coalesce(private.tux_ops_gateway_keys_v1(p_input,array['commandId','kind','previousWorkerId','previousSessionId','previousPresenceId','previousProofDigest','targetWorkerId','nextPresenceId','nextProofDigest','localFenceId','journalHighwater','journalDigest']),false) then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_INVALID';end if;
 kind:=p_input->>'kind';c:=(p_input->>'commandId')::uuid;f:=(p_input->>'localFenceId')::uuid;prev_w:=(p_input->>'previousWorkerId')::uuid;prev_s:=(p_input->>'previousSessionId')::uuid;prev_p:=(p_input->>'previousPresenceId')::uuid;prev_proof:=p_input->>'previousProofDigest';target:=(p_input->>'targetWorkerId')::uuid;next_p:=(p_input->>'nextPresenceId')::uuid;next_proof:=p_input->>'nextProofDigest';hw:=(p_input->>'journalHighwater')::bigint;jd:=p_input->>'journalDigest';
 if kind not in ('START_NEXT','SWITCH_WORKER','END_SHIFT') or kind is null or c is null or f is null or hw is null or hw not between 0 and 1000000 or jsonb_typeof(p_input->'journalHighwater') is distinct from 'number' or jd is null or jd!~'^[a-f0-9]{64}$' or
 (kind='START_NEXT' and (prev_w is not null or prev_s is not null or prev_p is not null or prev_proof is not null or p_current_credential is not null)) or
 (kind<>'START_NEXT' and (prev_w is null or prev_s is null or prev_p is null or prev_proof is null or prev_proof!~'^[a-f0-9]{64}$' or p_current_credential is null or p_current_credential!~'^[a-f0-9]{64}$')) or
 (kind='END_SHIFT' and (target is not null or next_p is not null or next_proof is not null or p_target_credential is not null)) or
 (kind<>'END_SHIFT' and (target is null or next_p is null or next_proof is null or next_proof!~'^[a-f0-9]{64}$' or p_target_credential is null or p_target_credential!~'^[a-f0-9]{64}$')) or next_p=prev_p then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_INVALID';end if;
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);s:=b.shop_id;
 -- A durable result can be read after presence revocation and even day close;
 -- mutation still requires enabled writer/active day below. Never expose PINs.
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 h:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
 select * into old from private.operations_multidevice_attendance_transition_outcomes where shop_id=s and command_id=c;
 if old.command_id is not null then
  if old.business_day_id<>p_day or old.epoch<>p_epoch or old.device_id<>p_device or old.request_digest<>h or old.local_fence_id<>f then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_CONFLICT';end if;
  return old.outcome;
 end if;
 perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);e:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if e.state<>'OPEN' or e.retired_at is not null or not exists(select 1 from private.operations_multidevice_activation_outcomes where shop_id=s and business_day_id=p_day and epoch=p_epoch and device_id=p_device) then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_FENCED';end if;
 if exists(select 1 from private.operations_multidevice_command_identities where shop_id=s and command_id=c) then raise exception 'TUX_MULTIDEVICE_COMMAND_IDENTITY_CONFLICT';end if;
 if private.tux_ops_protocol_journal_digest_v1(s,p_day,p_epoch,hw) is distinct from jd or exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.envelope_json->>'businessDayId'=p_day::text and not exists(select 1 from private.operations_multidevice_journal_receipts j where j.shop_id=s and j.business_day_id=p_day and j.epoch=p_epoch and j.event_id=r.event_id and j.payload_digest=r.payload_sha256)) then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_JOURNAL_REQUIRED';end if;
 if prev_w is not null then
  select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=s and id=prev_w and active for share;
  if credential is distinct from p_current_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
  p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,prev_p,prev_proof);
  if p.worker_id<>prev_w or p.worker_session_id<>prev_s then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_CONFLICT';end if;
  select * into prev from public.worker_sessions where shop_id=s and business_day_id=p_day and id=prev_s and worker_id=prev_w and ended_at is null for update;
  if prev.id is null then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_RECOVERY_REQUIRED';end if;
 end if;
 if target is not null then
  select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=s and id=target and active for share;
  if credential is distinct from p_target_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
  if exists(select 1 from private.operations_multidevice_presence where id=next_p) then raise exception 'TUX_MULTIDEVICE_PRESENCE_CONFLICT';end if;
  select * into a from private.operations_multidevice_attendance where shop_id=s and business_day_id=p_day and worker_id=target for update;
  if a.worker_session_id is not null then select * into next from public.worker_sessions where shop_id=s and business_day_id=p_day and id=a.worker_session_id and worker_id=target and ended_at is null for update;end if;
  if (a.worker_session_id is null and exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=target)) or (a.worker_session_id is not null and (next.id is null or (select count(*) from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=target)<>1)) then rejected:='ATTENDANCE_REVIEW_REQUIRED';end if;
 end if;
 select * into day from public.business_days where shop_id=s and id=p_day for update;
 if private.business_day_requires_recovery_v1(day.started_at,clock_timestamp()) then rejected:='END_DAY_REQUIRED';end if;
 if rejected is null and (exists(select 1 from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and state in ('QUEUED','CLAIMED')) or exists(select 1 from private.operations_offline_conflicts where shop_id=s and business_day_id=p_day and status<>'RESOLVED') or exists(select 1 from private.operations_multidevice_secondary_drafts where shop_id=s and business_day_id=p_day and state='OPEN') or exists(select 1 from private.operations_multidevice_purchase_receipts q where q.shop_id=s and q.business_day_id=p_day and q.epoch=p_epoch and not exists(select 1 from private.operations_multidevice_purchase_sync_proofs x where x.shop_id=q.shop_id and x.command_id=q.command_id and x.epoch=q.epoch and x.business_day_id=q.business_day_id))) then rejected:='WAIT_FOR_COMMAND_DRAIN';end if;
 if rejected is null and exists(select 1 from private.operations_multidevice_presence x where x.shop_id=s and x.business_day_id=p_day and x.device_id=p_device and x.revoked_at is null and x.id is distinct from prev_p) then rejected:='PRESENCE_SWITCH_REQUIRED';end if;
 if rejected is null and kind<>'START_NEXT' then
  plan:=private.tux_ops_managed_attendance_transition_plan_v1(p_auth,p_device,p_day,prev_p,prev_proof,kind,target,p_target_credential);
  if plan->>'state'='DISCONNECT_ONLY' then disposition:='PRESERVE';
  elsif plan->>'state'='PRIMARY_TRANSITION_REQUIRED' then disposition:=plan->>'previousDisposition';
  else rejected:=plan->>'state';end if;
 elsif kind='START_NEXT' then disposition:='NONE';end if;
 stamp:=date_trunc('milliseconds',clock_timestamp());
 if private.business_day_requires_recovery_v1(day.started_at,stamp) then rejected:='END_DAY_REQUIRED';end if;
 result:=jsonb_build_object('shopId',s,'businessDayId',p_day,'writerEpoch',p_epoch,'writerDeviceId',p_device,'activationId',e.activation_id,'commandId',c,'localFenceId',f,'kind',kind,'journalHighwater',hw,'journalDigest',jd);
 if rejected is not null then
  result:=result||jsonb_build_object('state','ATTENDANCE_REJECTED','code',rejected);
 else
  if disposition not in ('NONE','PRESERVE','END_SHIFT') or disposition is null then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_INVALID';end if;
  if prev.id is not null and stamp<prev.started_at then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_CLOCK';end if;
  if target is not null and next.id is null then new_session:=gen_random_uuid();end if;
  insert into private.operations_multidevice_attendance_transition_context(xid,shop_id,business_day_id,epoch,device_id,command_id,transition_at,end_session_id,end_worker_id,start_session_id,start_worker_id) values(pg_current_xact_id(),s,p_day,p_epoch,p_device,c,stamp,case when disposition='END_SHIFT' then prev.id end,case when disposition='END_SHIFT' then prev.worker_id end,new_session,case when new_session is not null then target end);
  if disposition='END_SHIFT' then update public.worker_sessions set ended_at=stamp where id=prev.id and shop_id=s and business_day_id=p_day and ended_at is null returning * into prev;if not found then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_RECOVERY_REQUIRED';end if;end if;
  if prev_p is not null then update private.operations_multidevice_presence set revoked_at=stamp where id=prev_p and revoked_at is null;if not found then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;end if;
  if new_session is not null then insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(new_session,s,p_day,target,p_device,stamp) returning * into next;insert into private.operations_multidevice_attendance(shop_id,business_day_id,worker_id,worker_session_id) values(s,p_day,target,new_session);end if;
  if next_p is not null then expires:=stamp+interval '15 minutes';insert into private.operations_multidevice_presence(id,shop_id,business_day_id,device_id,worker_id,worker_session_id,credential_digest,proof_digest,created_at,expires_at) values(next_p,s,p_day,p_device,target,next.id,p_target_credential,next_proof,stamp,expires);end if;
  delete from private.operations_multidevice_attendance_transition_context where xid=pg_current_xact_id();
  result:=result||jsonb_build_object('state','ATTENDANCE_APPLIED','transitionAt',stamp,'previousDisposition',disposition,'previousPresenceId',prev_p,'nextPresenceId',next_p,'nextPresenceExpiresAt',expires,'previousSession',case when prev.id is null then null else jsonb_build_object('id',prev.id,'shopId',s,'businessDayId',p_day,'workerId',prev.worker_id,'deviceId',prev.device_id,'startedAt',prev.started_at,'endedAt',prev.ended_at) end,'nextSession',case when next.id is null then null else jsonb_build_object('id',next.id,'shopId',s,'businessDayId',p_day,'workerId',next.worker_id,'deviceId',next.device_id,'startedAt',next.started_at,'endedAt',next.ended_at) end);
 end if;
 insert into private.operations_multidevice_attendance_transition_outcomes(shop_id,business_day_id,epoch,device_id,command_id,request_digest,local_fence_id,outcome) values(s,p_day,p_epoch,p_device,c,h,f,result);
 return result;
end $$;
create function private.tux_ops_read_primary_attendance_transition_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;old private.operations_multidevice_attendance_transition_outcomes%rowtype;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into old from private.operations_multidevice_attendance_transition_outcomes where shop_id=b.shop_id and command_id=p_command;
 if old.command_id is null then return null;end if;
 if old.business_day_id<>p_day or old.epoch<>p_epoch or old.device_id<>p_device then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_TRANSITION_CONFLICT';end if;
 return old.outcome;
end $$;
revoke all on function private.tux_ops_primary_attendance_transition_v1(uuid,uuid,uuid,bigint,jsonb,text,text),private.tux_ops_read_primary_attendance_transition_v1(uuid,uuid,uuid,bigint,uuid) from public,anon,authenticated,service_role;
commit;
