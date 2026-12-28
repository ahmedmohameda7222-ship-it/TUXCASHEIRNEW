-- Authenticated stage-only activation handshake. Explicit scoped private rollout remains empty by default.
begin;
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
 elsif p_action='PREFLIGHT_ACTIVATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','workerId','credentialDigest','attemptId','hydrationId','genesisDigest','stockProofId','configurationVersion','workerSessionId','attendanceDigest']) then
  return private.tux_ops_primary_activation_preflight_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'attemptId')::uuid,(p_input->>'hydrationId')::uuid,p_input->>'genesisDigest',(p_input->>'stockProofId')::uuid,(p_input->>'configurationVersion')::int,(p_input->>'workerSessionId')::uuid,p_input->>'attendanceDigest');
 elsif p_action='COMMIT_ACTIVATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','workerId','credentialDigest','attemptId','proofDigest']) then
  return private.tux_ops_commit_primary_activation_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'attemptId')::uuid,p_input->>'proofDigest');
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
