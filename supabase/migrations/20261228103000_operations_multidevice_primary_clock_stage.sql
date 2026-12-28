-- Read-only canonical server time for an exact designated primary opening.
begin;
create function private.tux_ops_primary_clock_v1(p_auth uuid,p_device uuid,p_activation uuid,p_day uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;now_at timestamptz;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation and business_day_id=p_day;
 if r.activation_id is null then raise exception 'TUX_MULTIDEVICE_OPEN_CONFLICT';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);perform private.tux_ops_protocol_writer_v1(b.shop_id,p_device,p_day,r.epoch);
 now_at:=clock_timestamp();
 return jsonb_build_object('shopId',r.shop_id,'businessDayId',r.business_day_id,'activationId',r.activation_id,'writerEpoch',r.epoch,'startedAt',r.started_at,'serverNow',now_at,'requiresPreviousDayClose',private.business_day_requires_recovery_v1(r.started_at,now_at));
end $$;
revoke all on function private.tux_ops_primary_clock_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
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
 elsif p_action='READ_CLOCK' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','businessDayId']) then
  return private.tux_ops_primary_clock_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'businessDayId')::uuid);
 elsif p_action='ACK_HYDRATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','hydrationId','genesisDigest']) then
  return private.tux_ops_ack_primary_hydration_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'hydrationId')::uuid,p_input->>'genesisDigest');
 end if;
 raise exception 'TUX_MULTIDEVICE_OPEN_INVALID';
end $$;
commit;
