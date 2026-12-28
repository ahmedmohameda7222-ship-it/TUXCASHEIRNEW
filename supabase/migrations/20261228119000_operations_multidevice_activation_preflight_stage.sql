-- Exact preparation readiness, before any capability may exist. This stage
-- deliberately does NOT authorize runtime activation; all typed operations and
-- native client integration must be proven before a separate release barrier.
begin;
create table private.operations_multidevice_activation_preflights (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,activation_id uuid not null,
 attempt_id uuid not null unique,device_id uuid not null,worker_id uuid not null,worker_session_id uuid not null,
 hydration_id uuid not null,stock_proof_id uuid not null,configuration_version integer not null,
 genesis_digest text not null check(genesis_digest~'^[0-9a-f]{64}$'),attendance_digest text not null check(attendance_digest~'^[0-9a-f]{64}$'),
 proof_digest text not null check(proof_digest~'^[0-9a-f]{64}$'),outcome jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id,attempt_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_open_intents(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_activation_preflights enable row level security;
revoke all on private.operations_multidevice_activation_preflights from public,anon,authenticated,service_role;
create trigger immutable_activation_preflight before update or delete on private.operations_multidevice_activation_preflights for each row execute function private.prevent_finance_movement_mutation_v1();
create function private.tux_ops_primary_activation_preflight_v1(p_auth uuid,p_device uuid,p_activation uuid,p_worker uuid,p_credential text,p_attempt uuid,p_hydration uuid,p_genesis text,p_stock uuid,p_config int,p_session uuid,p_attendance text) returns jsonb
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
 if (select count(*) from public.worker_sessions where shop_id=r.shop_id and business_day_id=r.business_day_id)<>1 or not exists(select 1 from public.worker_sessions where shop_id=r.shop_id and business_day_id=r.business_day_id and worker_id=p_worker and id=p_session and ended_at is null) or exists(select 1 from private.operations_multidevice_journal_receipts where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from public.operations_sync_event_receipts where shop_id=r.shop_id and envelope_json->>'businessDayId'=r.business_day_id::text) or exists(select 1 from public.orders where shop_id=r.shop_id and business_day_id=r.business_day_id) or exists(select 1 from private.operations_multidevice_commands where shop_id=r.shop_id and business_day_id=r.business_day_id) then raise exception 'TUX_MULTIDEVICE_ACTIVATION_HISTORY_CONFLICT';end if;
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
revoke all on function private.tux_ops_primary_activation_preflight_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,text,uuid,int,uuid,text) from public,anon,authenticated,service_role;
-- Avoid trying a prepared-only binding check when a historical non-prepared
-- stage writer has not yet finalized. The first read already verified exact writer.
create or replace function public.tux_ops_managed_primary_close_readback_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare result jsonb;
begin
 result:=private.tux_ops_primary_final_close_outcome_v1(p_auth,p_device,p_day,p_epoch);
 if result is not null then return result;end if;
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id=p_day and epoch=p_epoch and device_id=p_device) then return private.tux_ops_prepared_final_close_outcome_v1(p_auth,p_device,p_day,p_epoch);end if;
 return null;
end $$;
create or replace function public.tux_ops_managed_primary_open_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;a private.operations_multidevice_primary_open_attempts%rowtype;now_at timestamptz:=clock_timestamp();
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 if p_action='PIN_CANDIDATES' and p_input='{}'::jsonb then
  select * into a from private.operations_multidevice_primary_open_attempts where shop_id=b.shop_id and device_id=p_device for update;
  if a.device_id is not null and a.window_started_at>now_at-interval '5 minutes' and a.attempts>=5 then raise exception 'TUX_MULTIDEVICE_OPEN_RATE_LIMIT';end if;
  insert into private.operations_multidevice_primary_open_attempts(shop_id,device_id,window_started_at,attempts) values(b.shop_id,p_device,now_at,1)
  on conflict(shop_id,device_id) do update set window_started_at=case when operations_multidevice_primary_open_attempts.window_started_at<=now_at-interval '5 minutes' then now_at else operations_multidevice_primary_open_attempts.window_started_at end,attempts=case when operations_multidevice_primary_open_attempts.window_started_at<=now_at-interval '5 minutes' then 1 else operations_multidevice_primary_open_attempts.attempts+1 end;
  return (select coalesce(jsonb_agg(jsonb_build_object('workerId',id,'pinHash',pin_hash) order by id),'[]') from public.workers where shop_id=b.shop_id and active);
 elsif p_action='PREPARE' and private.tux_ops_gateway_keys_v1(p_input,array['workerId','credentialDigest','activationId']) then
  return private.tux_ops_prepare_primary_open_v1(p_auth,p_device,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'activationId')::uuid);
 elsif p_action='ACK_STOCK_BASELINE' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','proofId','watermark','movementCount','itemCount','digest']) then
  return private.tux_ops_ack_stock_baseline_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'proofId')::uuid,(p_input->>'watermark')::bigint,(p_input->>'movementCount')::bigint,(p_input->>'itemCount')::bigint,p_input->>'digest');
 elsif p_action='PREPARE_INITIAL_ATTENDANCE' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','workerId','credentialDigest','stockProofId','configurationVersion']) then
  return private.tux_ops_prepare_initial_attendance_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'stockProofId')::uuid,(p_input->>'configurationVersion')::int);
 elsif p_action='ACK_INITIAL_ATTENDANCE' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','workerSessionId','digest']) then
  return private.tux_ops_ack_initial_attendance_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'workerSessionId')::uuid,p_input->>'digest');
 elsif p_action='READ_PREPARED_RECOVERY' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','businessDayId']) then
  return private.tux_ops_read_prepared_recovery_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'businessDayId')::uuid);
 elsif p_action='FINALIZE_PREPARED_RECOVERY' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','businessDayId','workerId','credentialDigest','commandId','fingerprint','sealId','localFenceId','highwater','journalDigest','draftsResolved','counts']) then
  return private.tux_ops_finalize_prepared_empty_recovery_v1(p_auth,p_device,(p_input->>'businessDayId')::uuid,(p_input->>'activationId')::uuid,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'commandId')::uuid,p_input->>'fingerprint',(p_input->>'sealId')::uuid,(p_input->>'localFenceId')::uuid,(p_input->>'highwater')::bigint,p_input->>'journalDigest',(p_input->>'draftsResolved')::boolean,p_input->'counts');
 elsif p_action='READ_CLOCK' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','businessDayId']) then
  return private.tux_ops_primary_clock_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'businessDayId')::uuid);
 elsif p_action='ACK_HYDRATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','hydrationId','genesisDigest']) then
  return private.tux_ops_ack_primary_hydration_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'hydrationId')::uuid,p_input->>'genesisDigest');
 end if;
 raise exception 'TUX_MULTIDEVICE_OPEN_INVALID';
end $$;
commit;
