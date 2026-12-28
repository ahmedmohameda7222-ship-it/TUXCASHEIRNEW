-- Staged wage-safe activation redesign. No old real worker session is deleted.
begin;
alter table private.operations_multidevice_initial_attendance add column reservation_only boolean not null default false;
create or replace function private.tux_ops_prepare_initial_attendance_v1(p_auth uuid,p_device uuid,p_activation uuid,p_worker uuid,p_credential text,p_stock_proof uuid,p_config integer) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;a private.operations_multidevice_initial_attendance%rowtype;stock private.operations_multidevice_stock_baselines%rowtype;actual jsonb;credential text;session uuid;stamp timestamptz;prior text;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation for update;
 if r.activation_id is null or r.worker_id is distinct from p_worker or p_credential is null or p_config is null or p_config<1 or p_stock_proof is null or not exists(select 1 from private.operations_multidevice_open_hydrations where shop_id=r.shop_id and business_day_id=r.business_day_id) then raise exception 'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_INVALID';end if;
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=b.shop_id and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,r.business_day_id);perform private.tux_ops_protocol_writer_v1(b.shop_id,p_device,r.business_day_id,r.epoch);
 select * into a from private.operations_multidevice_initial_attendance where shop_id=r.shop_id and business_day_id=r.business_day_id;
 if a.worker_session_id is null then
  if private.business_day_requires_recovery_v1(r.started_at,clock_timestamp()) then return jsonb_build_object('state','RECOVERY_REQUIRED','businessDayId',r.business_day_id,'requiresPreviousDayClose',true);end if;
  select * into stock from private.operations_multidevice_stock_baselines where proof_id=p_stock_proof and shop_id=r.shop_id and business_day_id=r.business_day_id and epoch=r.epoch and activation_id=r.activation_id;
  if stock.proof_id is null then raise exception 'TUX_MULTIDEVICE_BASELINE_INVALID';end if;
  actual:=private.tux_ops_stock_baseline_snapshot_v1(r.shop_id);
  if actual->>'state'<>'MATCHABLE' or actual->>'digest' is distinct from stock.digest or actual->>'watermark' is distinct from stock.watermark::text or (select max(version) from public.operations_configuration_snapshots where shop_id=r.shop_id) is distinct from p_config then return jsonb_build_object('state','SYNC_REQUIRED','activationId',r.activation_id,'stockProofId',p_stock_proof,'configurationVersion',p_config);end if;
  if exists(select 1 from public.worker_sessions where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from private.operations_multidevice_attendance where shop_id=r.shop_id and business_day_id=r.business_day_id) then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_RECOVERY_REQUIRED';end if;
  session:=gen_random_uuid();stamp:=clock_timestamp();
  if private.business_day_requires_recovery_v1(r.started_at,stamp) then return jsonb_build_object('state','RECOVERY_REQUIRED','businessDayId',r.business_day_id,'requiresPreviousDayClose',true);end if;
  -- Reservation, not a payroll session. Actual wage starts only during final activation.
  insert into private.operations_multidevice_initial_attendance(shop_id,business_day_id,epoch,activation_id,worker_id,worker_session_id,stock_proof_id,configuration_version,started_at,reservation_only) values(r.shop_id,r.business_day_id,r.epoch,r.activation_id,r.worker_id,session,p_stock_proof,p_config,stamp,true) returning * into a;
 else
  -- Exact initial attendance survives lost response, even if the cutoff passed.
  -- Never generate a second session or backdate a new one.
  if a.worker_id<>p_worker or a.stock_proof_id<>p_stock_proof or a.configuration_version<>p_config then raise exception 'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_CONFLICT';end if;
 end if;
 return jsonb_build_object('state','ATTENDANCE_PREPARED','shopId',a.shop_id,'businessDayId',a.business_day_id,'activationId',a.activation_id,'workerId',a.worker_id,'workerSessionId',a.worker_session_id,'stockProofId',a.stock_proof_id,'configurationVersion',a.configuration_version,'startedAt',a.started_at,'reservationOnly',a.reservation_only,'requiresPreviousDayClose',private.business_day_requires_recovery_v1(r.started_at,clock_timestamp()));
end $$;
create or replace function private.tux_ops_read_prepared_recovery_v1(p_auth uuid,p_device uuid,p_activation uuid,p_day uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;o private.operations_multidevice_open_intents%rowtype;w private.operations_multidevice_writer_epochs%rowtype;h private.operations_multidevice_open_hydrations%rowtype;a private.operations_multidevice_initial_attendance%rowtype;day public.business_days%rowtype;methods jsonb;result jsonb;genesis text;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into o from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation and business_day_id=p_day for update;
 if o.activation_id is null then raise exception 'TUX_MULTIDEVICE_OPEN_CONFLICT';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select * into day from public.business_days where shop_id=b.shop_id and id=p_day for update;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=b.shop_id and business_day_id=p_day and epoch=o.epoch for update;
 if day.status is distinct from 'OPEN' or w.writer_device_id is distinct from p_device or w.activation_id is distinct from p_activation or day.started_at is distinct from o.started_at or day.started_by_worker_id is distinct from o.worker_id then raise exception 'TUX_MULTIDEVICE_OPEN_CONFLICT';end if;
 result:=jsonb_build_object('shopId',b.shop_id,'businessDayId',p_day,'activationId',p_activation,'writerEpoch',o.epoch,'startedAt',o.started_at);
 -- Even a revoked capability indicates this was not necessarily a never-active day.
 if exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=b.shop_id and business_day_id=p_day) then return result||jsonb_build_object('state','ACTIVE_WORKFLOW_REQUIRED');end if;
 if not private.business_day_requires_recovery_v1(o.started_at,clock_timestamp()) then return result||jsonb_build_object('state','CONTINUE_PREPARATION');end if;
 if w.state<>'OPEN' or day.last_allocated_display_order_no<>0 or exists(select 1 from public.orders where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.expenses where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.inventory_movements where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.reconciliations where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.cashier_reconciliations where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.direct_purchase_payments where business_day_id=p_day) or exists(select 1 from public.operations_sync_event_receipts where shop_id=b.shop_id and envelope_json->>'businessDayId'=p_day::text) or exists(select 1 from private.operations_multidevice_commands where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_journal_receipts where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_secondary_drafts where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_presence where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_local_pos_receipts where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_local_done_receipts where shop_id=b.shop_id and business_day_id=p_day) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 select * into a from private.operations_multidevice_initial_attendance where shop_id=b.shop_id and business_day_id=p_day;
 if a.worker_session_id is not null and not a.reservation_only then
  if (select count(*) from public.worker_sessions where shop_id=b.shop_id and business_day_id=p_day)<>1 or not exists(select 1 from public.worker_sessions where id=a.worker_session_id and shop_id=b.shop_id and business_day_id=p_day and worker_id=a.worker_id and started_at=a.started_at and ended_at is null) or not exists(select 1 from private.operations_multidevice_attendance where shop_id=b.shop_id and business_day_id=p_day and worker_id=a.worker_id and worker_session_id=a.worker_session_id) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
  return result||jsonb_build_object('state','ATTENDANCE_REVIEW_REQUIRED','workerSessionId',a.worker_session_id,'attendanceStartedAt',a.started_at);
 end if;
 if exists(select 1 from public.worker_sessions where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_attendance where shop_id=b.shop_id and business_day_id=p_day) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 select * into h from private.operations_multidevice_open_hydrations where shop_id=b.shop_id and business_day_id=p_day;
 if h.hydration_id is null then return result||jsonb_build_object('state','HYDRATION_REQUIRED');end if;
 genesis:=private.tux_ops_protocol_journal_digest_v1(b.shop_id,p_day,o.epoch,0);
 if h.genesis_digest is distinct from genesis then raise exception 'TUX_MULTIDEVICE_OPEN_HYDRATION_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||b.shop_id::text,0));
 if not exists(select 1 from private.business_day_opening_reconciliation_authority where shop_id=b.shop_id and business_day_id=p_day and complete) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 select jsonb_agg(jsonb_build_object('paymentMethodId',m.id,'label',m.display_name,'logicType',m.logic_type,'expectedMinor',0) order by m.id) into methods from private.tux_required_reconciliation_methods_v2(b.shop_id,p_day,null) m;
 if methods is null or (select count(*) from jsonb_array_elements(methods)x where x->>'logicType'='CASH')<>1 then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 result:=result||jsonb_build_object('state','PREPARED_EMPTY_RECONCILIATION_REQUIRED','hydrationId',h.hydration_id,'genesisDigest',genesis,'requiredHighwater',0,'methods',methods);
 return result||jsonb_build_object('fingerprint',encode(sha256(convert_to(result::text,'UTF8')),'hex'));
end $$;
create or replace function private.tux_ops_primary_activation_preflight_v1(p_auth uuid,p_device uuid,p_activation uuid,p_worker uuid,p_credential text,p_attempt uuid,p_hydration uuid,p_genesis text,p_stock uuid,p_config int,p_session uuid,p_attendance text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;h private.operations_multidevice_open_hydrations%rowtype;a private.operations_multidevice_initial_attendance%rowtype;ack private.operations_multidevice_initial_attendance_acks%rowtype;stock private.operations_multidevice_stock_baselines%rowtype;w private.operations_multidevice_writer_epochs%rowtype;prior private.operations_multidevice_activation_preflights%rowtype;credential text;actual jsonb;proof jsonb;digest text;answer jsonb;
begin
 if p_attempt is null or p_hydration is null or p_stock is null or p_session is null or p_config is null or p_config<1 or p_genesis is null or p_genesis!~'^[0-9a-f]{64}$' or p_attendance is null or p_attendance!~'^[0-9a-f]{64}$' or p_credential is null or p_credential!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_ACTIVATION_PREFLIGHT_INVALID';end if;
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and activation_id=p_activation and device_id=p_device and binding_id=b.binding_id and worker_id=p_worker;
 if r.activation_id is null then raise exception 'TUX_MULTIDEVICE_ACTIVATION_PREFLIGHT_INVALID';end if;
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=b.shop_id and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,r.business_day_id);w:=private.tux_ops_protocol_writer_v1(b.shop_id,p_device,r.business_day_id,r.epoch);
 if w.state<>'OPEN' or w.retired_at is not null or exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=r.shop_id and business_day_id=r.business_day_id) then raise exception 'TUX_MULTIDEVICE_ACTIVATION_STATE_INVALID';end if;
 select * into h from private.operations_multidevice_open_hydrations where shop_id=r.shop_id and business_day_id=r.business_day_id and activation_id=r.activation_id;
 select * into a from private.operations_multidevice_initial_attendance where shop_id=r.shop_id and business_day_id=r.business_day_id and activation_id=r.activation_id;
 select * into ack from private.operations_multidevice_initial_attendance_acks where shop_id=r.shop_id and business_day_id=r.business_day_id and activation_id=r.activation_id;
 select * into stock from private.operations_multidevice_stock_baselines where proof_id=p_stock and shop_id=r.shop_id and business_day_id=r.business_day_id and epoch=r.epoch and activation_id=r.activation_id;
 if h.hydration_id is distinct from p_hydration or h.genesis_digest is distinct from p_genesis or ack.worker_session_id is distinct from p_session or ack.digest is distinct from p_attendance or a.worker_session_id is distinct from p_session or a.worker_id is distinct from p_worker or stock.proof_id is null or private.tux_ops_protocol_journal_digest_v1(r.shop_id,r.business_day_id,r.epoch,0) is distinct from p_genesis then raise exception 'TUX_MULTIDEVICE_ACTIVATION_PREFLIGHT_INVALID';end if;
 if not a.reservation_only or exists(select 1 from public.worker_sessions where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from private.operations_multidevice_attendance where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from private.operations_multidevice_journal_receipts where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from public.operations_sync_event_receipts where shop_id=r.shop_id and envelope_json->>'businessDayId'=r.business_day_id::text) or exists(select 1 from public.orders where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from private.operations_multidevice_commands where shop_id=r.shop_id and business_day_id=r.business_day_id) then raise exception 'TUX_MULTIDEVICE_ACTIVATION_HISTORY_CONFLICT';end if;
 proof:=jsonb_build_object('shopId',r.shop_id,'businessDayId',r.business_day_id,'writerEpoch',r.epoch,'writerDeviceId',r.device_id,'activationId',r.activation_id,'attemptId',p_attempt,'workerId',p_worker,'workerSessionId',p_session,'hydrationId',p_hydration,'genesisDigest',p_genesis,'stockProofId',p_stock,'configurationVersion',p_config,'attendanceDigest',p_attendance);
 digest:=encode(sha256(convert_to(proof::text,'UTF8')),'hex');
 select * into prior from private.operations_multidevice_activation_preflights where attempt_id=p_attempt;
 if prior.attempt_id is not null and (prior.shop_id<>r.shop_id or prior.business_day_id<>r.business_day_id or prior.proof_digest<>digest) then raise exception 'TUX_MULTIDEVICE_ACTIVATION_PREFLIGHT_CONFLICT';end if;
 if private.business_day_requires_recovery_v1(r.started_at,clock_timestamp()) then return jsonb_build_object('state','RECOVERY_REQUIRED','businessDayId',r.business_day_id,'attemptId',p_attempt);end if;
 actual:=private.tux_ops_stock_baseline_snapshot_v1(r.shop_id);
 if actual->>'state'<>'MATCHABLE' or actual->>'digest' is distinct from stock.digest or actual->>'watermark' is distinct from stock.watermark::text or actual->>'movementCount' is distinct from stock.movement_count::text or actual->>'itemCount' is distinct from stock.item_count::text or (select max(version) from public.operations_configuration_snapshots where shop_id=r.shop_id) is distinct from p_config then return jsonb_build_object('state','SYNC_REQUIRED','businessDayId',r.business_day_id,'attemptId',p_attempt);end if;
 if private.business_day_requires_recovery_v1(r.started_at,clock_timestamp()) then return jsonb_build_object('state','RECOVERY_REQUIRED','businessDayId',r.business_day_id,'attemptId',p_attempt);end if;
 if prior.attempt_id is not null then return prior.outcome;end if;
 answer:=proof||jsonb_build_object('state','PREFLIGHT_VERIFIED_NOT_ACTIVE','proofDigest',digest);
 insert into private.operations_multidevice_activation_preflights(shop_id,business_day_id,epoch,activation_id,attempt_id,device_id,worker_id,worker_session_id,hydration_id,stock_proof_id,configuration_version,genesis_digest,attendance_digest,proof_digest,outcome) values(r.shop_id,r.business_day_id,r.epoch,r.activation_id,p_attempt,p_device,p_worker,p_session,p_hydration,p_stock,p_config,p_genesis,p_attendance,digest,answer);
 return answer;
end $$;

-- Default-empty rollout. No worker-facing activation route.
create table private.operations_multidevice_rollout_approvals (
 shop_id uuid primary key references public.shops(id),protocol text not null check(protocol='TUX_MANAGED_STAGE_V1'),approved_at timestamptz not null default clock_timestamp(),revoked_at timestamptz
);
alter table private.operations_multidevice_rollout_approvals enable row level security;
revoke all on private.operations_multidevice_rollout_approvals from public,anon,authenticated,service_role;
create table private.operations_multidevice_activation_outcomes (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,activation_id uuid not null unique,attempt_id uuid not null unique,device_id uuid not null,worker_id uuid not null,worker_session_id uuid not null unique,proof_digest text not null check(proof_digest~'^[0-9a-f]{64}$'),started_at timestamptz not null,outcome jsonb not null,
 primary key(shop_id,business_day_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_open_intents(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(worker_session_id) references public.worker_sessions(id) on delete restrict
);
alter table private.operations_multidevice_activation_outcomes enable row level security;
revoke all on private.operations_multidevice_activation_outcomes from public,anon,authenticated,service_role;
create trigger immutable_activation_outcome before update or delete on private.operations_multidevice_activation_outcomes for each row execute function private.prevent_finance_movement_mutation_v1();
create function private.tux_ops_commit_primary_activation_v1(p_auth uuid,p_device uuid,p_activation uuid,p_worker uuid,p_credential text,p_attempt uuid,p_proof text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;ready private.operations_multidevice_activation_preflights%rowtype;old private.operations_multidevice_activation_outcomes%rowtype;credential text;fresh jsonb;stamp timestamptz;prior text;answer jsonb;
begin
 if p_attempt is null or p_proof is null or p_proof!~'^[0-9a-f]{64}$' or p_credential is null or p_credential!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_ACTIVATION_INVALID';end if;
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and activation_id=p_activation and device_id=p_device and binding_id=b.binding_id and worker_id=p_worker;
 if r.activation_id is null then raise exception 'TUX_MULTIDEVICE_ACTIVATION_INVALID';end if;
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=b.shop_id and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 select * into old from private.operations_multidevice_activation_outcomes where shop_id=r.shop_id and business_day_id=r.business_day_id;
 if old.activation_id is not null then
  if old.attempt_id<>p_attempt or old.proof_digest<>p_proof or old.device_id<>p_device or old.worker_id<>p_worker then raise exception 'TUX_MULTIDEVICE_ACTIVATION_CONFLICT';end if;
  return old.outcome;
 end if;
 if not exists(select 1 from private.operations_multidevice_rollout_approvals where shop_id=r.shop_id and protocol='TUX_MANAGED_STAGE_V1' and revoked_at is null) then raise exception 'TUX_MULTIDEVICE_ROLLOUT_DISABLED';end if;
 select * into ready from private.operations_multidevice_activation_preflights where shop_id=r.shop_id and business_day_id=r.business_day_id and activation_id=p_activation and attempt_id=p_attempt and worker_id=p_worker and device_id=p_device;
 if ready.attempt_id is null or ready.proof_digest<>p_proof then raise exception 'TUX_MULTIDEVICE_ACTIVATION_INVALID';end if;
 fresh:=private.tux_ops_primary_activation_preflight_v1(p_auth,p_device,p_activation,p_worker,p_credential,p_attempt,ready.hydration_id,ready.genesis_digest,ready.stock_proof_id,ready.configuration_version,ready.worker_session_id,ready.attendance_digest);
 if fresh->>'state'<>'PREFLIGHT_VERIFIED_NOT_ACTIVE' then return fresh;end if;
 stamp:=clock_timestamp();if private.business_day_requires_recovery_v1(r.started_at,stamp) then return jsonb_build_object('state','RECOVERY_REQUIRED','businessDayId',r.business_day_id,'attemptId',p_attempt);end if;
 prior:=coalesce(current_setting('tux.prepared_initial_attendance_context',true),'');
 perform set_config('tux.prepared_initial_attendance_context',jsonb_build_object('shopId',r.shop_id,'dayId',r.business_day_id,'workerId',p_worker,'sessionId',ready.worker_session_id,'deviceId',p_device,'startedAt',stamp)::text,true);
 insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(ready.worker_session_id,r.shop_id,r.business_day_id,p_worker,p_device,stamp);
 perform set_config('tux.prepared_initial_attendance_context',prior,true);
 insert into private.operations_multidevice_attendance(shop_id,business_day_id,worker_id,worker_session_id) values(r.shop_id,r.business_day_id,p_worker,ready.worker_session_id);
 insert into private.operations_multidevice_gateway_capabilities(shop_id,business_day_id,epoch) values(r.shop_id,r.business_day_id,r.epoch);
 answer:=jsonb_build_object('state','SERVER_ACTIVATED','shopId',r.shop_id,'businessDayId',r.business_day_id,'writerDeviceId',r.device_id,'writerEpoch',r.epoch,'activationId',r.activation_id,'attemptId',p_attempt,'proofDigest',p_proof,'workerId',p_worker,'workerSessionId',ready.worker_session_id,'startedAt',stamp,'configurationVersion',ready.configuration_version,'stockProofId',ready.stock_proof_id);
 insert into private.operations_multidevice_activation_outcomes(shop_id,business_day_id,epoch,activation_id,attempt_id,device_id,worker_id,worker_session_id,proof_digest,started_at,outcome) values(r.shop_id,r.business_day_id,r.epoch,r.activation_id,p_attempt,p_device,p_worker,ready.worker_session_id,p_proof,stamp,answer);
 return answer;
exception when others then perform set_config('tux.prepared_initial_attendance_context',coalesce(prior,''),true);raise;
end $$;
revoke all on function private.tux_ops_commit_primary_activation_v1(uuid,uuid,uuid,uuid,text,uuid,text) from public,anon,authenticated,service_role;
commit;
