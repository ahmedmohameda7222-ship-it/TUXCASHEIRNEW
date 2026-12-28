-- Service-only allowlisted transport. Capability registry starts EMPTY.
-- No activation, auto-enrollment, takeover, or changes to V1 write paths.
begin;
create table private.operations_multidevice_gateway_capabilities (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,
 created_at timestamptz not null default clock_timestamp(),revoked_at timestamptz,
 primary key(shop_id,business_day_id,epoch),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 check(revoked_at is null or revoked_at>=created_at)
);
alter table private.operations_multidevice_gateway_capabilities enable row level security;
revoke all on private.operations_multidevice_gateway_capabilities from public,anon,authenticated,service_role;

create function private.tux_ops_gateway_require_enabled_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint default null) returns uuid
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'TUX_MULTIDEVICE_UNSUPPORTED_ISOLATION';end if;
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id join public.shops sh on sh.id=d.shop_id where d.id=p_device and d.shop_id=s and d.auth_user_id=p_auth and d.active and m.role='OPERATIONS_DEVICE' and m.active and sh.active and sh.lifecycle_state='ACTIVE' for share of d,m,sh;
 if not found then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform 1 from private.operations_multidevice_gateway_capabilities c where c.shop_id=s and c.business_day_id=p_day and (p_epoch is null or c.epoch=p_epoch) and c.revoked_at is null for share;
 if not found then raise exception 'TUX_MULTIDEVICE_GATEWAY_DISABLED';end if;
 return s;
end $$;

create function private.tux_ops_gateway_keys_v1(p_input jsonb,p_keys text[]) returns boolean
language sql immutable set search_path=pg_catalog as $$
 select jsonb_typeof(p_input)='object' and (select array_agg(k order by k) from jsonb_object_keys(p_input) k) is not distinct from (select array_agg(k order by k) from unnest(p_keys) k)
$$;

create function public.tux_ops_managed_secondary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;presence uuid;proof text;discovery jsonb;base text[]:=array['dayId','presenceId','proofDigest'];
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>32768 then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 if p_action='DISCOVER' and p_input='{}'::jsonb then
  discovery:=private.tux_ops_managed_discover_v1(p_auth,p_device);
  if discovery is null then return null;end if;
  perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,(discovery->>'businessDayId')::uuid,(discovery->>'epoch')::bigint);
  return discovery;
 end if;
 d:=(p_input->>'dayId')::uuid;
 perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,null);
 if p_action='PIN_CANDIDATES' and private.tux_ops_gateway_keys_v1(p_input,array['dayId']) then
  return private.tux_ops_presence_pin_candidates_v1(p_auth,p_device,d);
 end if;
 presence:=(p_input->>'presenceId')::uuid;proof:=p_input->>'proofDigest';
 if p_action='LOGIN' and private.tux_ops_gateway_keys_v1(p_input,base||array['workerId','credentialDigest']) then
  return private.tux_ops_presence_pin_login_v1(p_auth,p_device,d,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',presence,proof);
 elsif p_action='PICKUPS' and private.tux_ops_gateway_keys_v1(p_input,base||array['after']) then
  return private.tux_ops_managed_pickups_v1(p_auth,p_device,d,presence,proof,(p_input->>'after')::uuid);
 elsif p_action='READ_READY' and private.tux_ops_gateway_keys_v1(p_input,base||array['orderId']) then
  return private.tux_ops_presence_read_ready_v1(p_auth,p_device,d,presence,proof,(p_input->>'orderId')::uuid);
 elsif p_action='READ_COLLECTION' and private.tux_ops_gateway_keys_v1(p_input,base||array['orderId']) then
  return private.tux_ops_presence_read_collection_v1(p_auth,p_device,d,presence,proof,(p_input->>'orderId')::uuid);
 elsif p_action='SUBMIT_READY' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','orderId','revision']) then
  return private.tux_ops_presence_enqueue_ready_v1(p_auth,p_device,d,presence,proof,(p_input->>'commandId')::uuid,(p_input->>'orderId')::uuid,(p_input->>'revision')::bigint);
 elsif p_action='SUBMIT_DONE' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','orderId','revision','configurationVersion']) then
  return private.tux_ops_presence_enqueue_done_v1(p_auth,p_device,d,presence,proof,(p_input->>'commandId')::uuid,(p_input->>'orderId')::uuid,(p_input->>'revision')::bigint,(p_input->>'configurationVersion')::int);
 elsif p_action='COMMAND_STATUS' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId']) then
  return private.tux_ops_presence_command_status_v1(p_auth,p_device,d,presence,proof,(p_input->>'commandId')::uuid);
 elsif p_action='DISCONNECT' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return to_jsonb(private.tux_ops_presence_disconnect_v1(p_auth,p_device,d,presence,proof));
 elsif p_action='CLOSE_PREPARE' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId']) then
  return private.tux_ops_close_prepare_v1(p_auth,p_device,d,presence,proof,(p_input->>'sealId')::uuid);
 elsif p_action='CLOSE_STATUS' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId']) then
  return private.tux_ops_close_status_v1(p_auth,p_device,d,presence,proof,(p_input->>'sealId')::uuid);
 elsif p_action='CLOSE_PREVIEW' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId']) then
  return private.tux_ops_close_preview_v1(p_auth,p_device,d,presence,proof,(p_input->>'sealId')::uuid);
 elsif p_action='CLOSE_FINALIZE' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId','commandId','fingerprint','counts']) then
  return private.tux_ops_close_finalize_v1(p_auth,p_device,d,presence,proof,(p_input->>'sealId')::uuid,(p_input->>'commandId')::uuid,p_input->>'fingerprint',p_input->'counts');
 end if;
 raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';
end $$;

create function public.tux_ops_managed_primary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;e bigint;base text[]:=array['dayId','epoch'];
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>1048576 then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 d:=(p_input->>'dayId')::uuid;e:=(p_input->>'epoch')::bigint;
 if e is null then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,e);
 if p_action='CLAIM_READY' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_ready_only_v1(p_auth,p_device,d,e);
 elsif p_action='CLAIM_SETTLEMENT' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_settlement_v1(p_auth,p_device,d,e);
 elsif p_action='MATERIALIZE_READY' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_ready_v1(p_auth,p_device,d,e,p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_DONE' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_done_v1(p_auth,p_device,d,e,p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='CLOSE_STATUS' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_primary_close_status_v1(p_auth,p_device,d,e);
 elsif p_action='CLOSE_FREEZE' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId']) then
  return to_jsonb(private.tux_ops_close_final_freeze_v1(p_auth,p_device,d,e,(p_input->>'sealId')::uuid));
 elsif p_action='CLOSE_VERIFY' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId','localFenceId','highwater','journalDigest','draftsResolved']) then
  return to_jsonb(private.tux_ops_close_verify_journal_v1(p_auth,p_device,d,e,(p_input->>'sealId')::uuid,(p_input->>'localFenceId')::uuid,(p_input->>'highwater')::bigint,p_input->>'journalDigest',(p_input->>'draftsResolved')::boolean));
 end if;
 raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';
end $$;
revoke all on function private.tux_ops_gateway_require_enabled_v1(uuid,uuid,uuid,bigint),private.tux_ops_gateway_keys_v1(jsonb,text[]) from public,anon,authenticated,service_role;
revoke all on function public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb),public.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb),public.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb) to service_role;
commit;
