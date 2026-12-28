-- Initial canonical attendance after stock baseline. Not active Operations.
begin;
create table private.operations_multidevice_initial_attendance (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,activation_id uuid not null unique,
 worker_id uuid not null,worker_session_id uuid not null unique,stock_proof_id uuid not null references private.operations_multidevice_stock_baselines(proof_id),
 configuration_version integer not null,started_at timestamptz not null,
 primary key(shop_id,business_day_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_open_intents(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_initial_attendance enable row level security;
revoke all on private.operations_multidevice_initial_attendance from public,anon,authenticated,service_role;
create table private.operations_multidevice_initial_attendance_acks (
 shop_id uuid not null,business_day_id uuid not null,activation_id uuid not null unique,worker_session_id uuid not null unique,
 digest text not null check(digest~'^[0-9a-f]{64}$'),recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id),foreign key(shop_id,business_day_id) references private.operations_multidevice_initial_attendance(shop_id,business_day_id)
);
alter table private.operations_multidevice_initial_attendance_acks enable row level security;
revoke all on private.operations_multidevice_initial_attendance_acks from public,anon,authenticated,service_role;

create or replace function private.tux_ops_prepared_day_write_fence_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare olds uuid;news uuid;expected text;
begin
 if tg_op<>'INSERT' then olds:=(to_jsonb(old)->>tg_argv[0])::uuid;end if;
 if tg_op<>'DELETE' then news:=(to_jsonb(new)->>tg_argv[0])::uuid;end if;
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id in (olds,news)) then
  if tg_table_schema='public' and tg_table_name='worker_sessions' and tg_op='INSERT' then
   expected:=jsonb_build_object('shopId',new.shop_id,'dayId',new.business_day_id,'workerId',new.worker_id,'sessionId',new.id,'deviceId',new.device_id,'startedAt',new.started_at)::text;
   if current_setting('tux.prepared_initial_attendance_context',true) is not distinct from expected and new.ended_at is null then return new;end if;
  end if;
  raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';
 end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;
create function private.tux_ops_prepare_initial_attendance_v1(p_auth uuid,p_device uuid,p_activation uuid,p_worker uuid,p_credential text,p_stock_proof uuid,p_config integer) returns jsonb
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
  prior:=coalesce(current_setting('tux.prepared_initial_attendance_context',true),'');
  perform set_config('tux.prepared_initial_attendance_context',jsonb_build_object('shopId',r.shop_id,'dayId',r.business_day_id,'workerId',r.worker_id,'sessionId',session,'deviceId',r.device_id,'startedAt',stamp)::text,true);
  insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(session,r.shop_id,r.business_day_id,r.worker_id,r.device_id,stamp);
  perform set_config('tux.prepared_initial_attendance_context',prior,true);
  insert into private.operations_multidevice_attendance(shop_id,business_day_id,worker_id,worker_session_id) values(r.shop_id,r.business_day_id,r.worker_id,session);
  insert into private.operations_multidevice_initial_attendance(shop_id,business_day_id,epoch,activation_id,worker_id,worker_session_id,stock_proof_id,configuration_version,started_at) values(r.shop_id,r.business_day_id,r.epoch,r.activation_id,r.worker_id,session,p_stock_proof,p_config,stamp) returning * into a;
 else
  -- Exact initial attendance survives lost response, even if the cutoff passed.
  -- Never generate a second session or backdate a new one.
  if a.worker_id<>p_worker or a.stock_proof_id<>p_stock_proof or a.configuration_version<>p_config then raise exception 'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_CONFLICT';end if;
 end if;
 return jsonb_build_object('state','ATTENDANCE_PREPARED','shopId',a.shop_id,'businessDayId',a.business_day_id,'activationId',a.activation_id,'workerId',a.worker_id,'workerSessionId',a.worker_session_id,'stockProofId',a.stock_proof_id,'configurationVersion',a.configuration_version,'startedAt',a.started_at,'requiresPreviousDayClose',private.business_day_requires_recovery_v1(r.started_at,clock_timestamp()));
exception when others then perform set_config('tux.prepared_initial_attendance_context',coalesce(prior,''),true);raise;
end $$;
create function private.tux_ops_ack_initial_attendance_v1(p_auth uuid,p_device uuid,p_activation uuid,p_session uuid,p_digest text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;a private.operations_multidevice_initial_attendance%rowtype;r private.operations_multidevice_open_intents%rowtype;old private.operations_multidevice_initial_attendance_acks%rowtype;expected text;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation;
 select * into a from private.operations_multidevice_initial_attendance where shop_id=b.shop_id and activation_id=p_activation for update;
 if r.activation_id is null or a.worker_session_id is null or a.worker_session_id is distinct from p_session or p_digest is null or p_digest!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_INVALID';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,r.business_day_id);
 expected:=encode(sha256(convert_to('TUX_MANAGED_ATTENDANCE_V1:'||a.shop_id::text||':'||a.business_day_id::text||':'||a.worker_id::text||':'||a.worker_session_id::text||':'||to_char(a.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'UTF8')),'hex');
 if expected<>p_digest then raise exception 'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_INVALID';end if;
 select * into old from private.operations_multidevice_initial_attendance_acks where shop_id=a.shop_id and business_day_id=a.business_day_id;
 if old.worker_session_id is not null then if old.worker_session_id<>p_session or old.digest<>p_digest then raise exception 'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_CONFLICT';end if;
 else insert into private.operations_multidevice_initial_attendance_acks(shop_id,business_day_id,activation_id,worker_session_id,digest) values(a.shop_id,a.business_day_id,a.activation_id,a.worker_session_id,p_digest);end if;
 return jsonb_build_object('state','ATTENDANCE_RECORDED','activationId',p_activation,'workerSessionId',p_session,'digest',p_digest);
end $$;
revoke all on function private.tux_ops_prepare_initial_attendance_v1(uuid,uuid,uuid,uuid,text,uuid,integer),private.tux_ops_ack_initial_attendance_v1(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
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
 elsif p_action='ACK_HYDRATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','hydrationId','genesisDigest']) then
  return private.tux_ops_ack_primary_hydration_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'hydrationId')::uuid,p_input->>'genesisDigest');
 end if;
 raise exception 'TUX_MULTIDEVICE_OPEN_INVALID';
end $$;
commit;
