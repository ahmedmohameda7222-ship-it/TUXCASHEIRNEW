-- Managed POS claim/receipt gateway remains behind the default-empty epoch
-- capability. Legacy Ready/Done adapters retain their original discrimination.
begin;
create function private.tux_ops_resolve_pos_draft_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_draft uuid) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype;r private.operations_multidevice_secondary_drafts%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 select * into r from private.operations_multidevice_secondary_drafts where shop_id=p.shop_id and business_day_id=p_day and draft_id=p_draft for update;
 if r.draft_id is null or r.device_id<>p_device or r.worker_id<>p.worker_id then raise exception 'TUX_MULTIDEVICE_DRAFT_INVALID';end if;
 if r.state='RESOLVED' then return r.state;end if;
 if exists(select 1 from private.operations_multidevice_pos_intents pi join private.operations_multidevice_commands c on c.shop_id=pi.shop_id and c.business_day_id=pi.business_day_id and c.command_id=pi.command_id where pi.shop_id=p.shop_id and pi.business_day_id=p_day and pi.draft_id=p_draft and c.state in ('QUEUED','CLAIMED')) then raise exception 'TUX_MULTIDEVICE_COMMANDS_PENDING';end if;
 update private.operations_multidevice_secondary_drafts set state='RESOLVED',resolved_at=clock_timestamp() where shop_id=p.shop_id and business_day_id=p_day and draft_id=p_draft;
 return 'RESOLVED';
end $$;
create function private.tux_ops_claim_managed_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint)
returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
 c private.operations_multidevice_commands%rowtype; reply jsonb; authorized boolean; rejection text;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if w.state='JOURNAL_VERIFIED' then return null;end if;
 select * into c from private.operations_multidevice_commands
 where shop_id=s and business_day_id=p_day and epoch=p_epoch and state in ('CLAIMED','QUEUED')
 order by case when state='CLAIMED' then 0 else 1 end,admission_no limit 1 for update;
 if c.command_id is null then return null;end if;
 if c.command_kind not in ('READY_FOR_PICKUP','MARK_DONE','PLACE_ORDER') then raise exception 'TUX_MULTIDEVICE_TYPED_HANDLER_UNAVAILABLE';end if;
 if c.state='CLAIMED' then
  return private.tux_ops_protocol_claim_next_v1(p_auth,p_device,p_day,p_epoch);
 end if;
 select true into authorized from private.operations_multidevice_presence pr
 join public.workers worker on worker.id=pr.worker_id and worker.shop_id=pr.shop_id
 join public.worker_sessions ws on ws.id=pr.worker_session_id and ws.worker_id=pr.worker_id and ws.shop_id=pr.shop_id and ws.business_day_id=pr.business_day_id
 join public.devices d on d.id=pr.device_id and d.shop_id=pr.shop_id
 join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id and m.role='OPERATIONS_DEVICE'
 where pr.id=c.requester_presence_id and pr.shop_id=s and pr.business_day_id=p_day and pr.worker_id=c.requester_worker_id and pr.device_id=c.requester_device_id
 and pr.revoked_at is null and pr.expires_at>clock_timestamp() and pr.proof_digest is not null and pr.credential_digest is not null
 and worker.active and d.active and m.active and ws.ended_at is null
 and encode(sha256(convert_to(worker.pin_hash,'UTF8')),'hex')=pr.credential_digest
 for share of pr,worker,ws,d,m;
 if authorized is true and c.command_kind='MARK_DONE' then
  begin
   perform private.tux_ops_assert_collection_admissible_v1(s,p_day,(c.command_input->>'orderId')::uuid,c.expected_order_revision,c.expected_configuration_version);
  exception when raise_exception then
   rejection:=case sqlerrm when 'TUX_MULTIDEVICE_STALE_CONFIGURATION' then 'STALE_CONFIGURATION' when 'TUX_MULTIDEVICE_STALE_ORDER_REVISION' then 'STALE_ORDER_REVISION' when 'TUX_MULTIDEVICE_COLLECTION_INVALID' then 'VALIDATION_FAILED' else null end;
   if rejection is null then raise;end if;
  end;
 end if;
 if authorized is true and c.command_kind='PLACE_ORDER' then
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||s::text,0));
  if (select max(version) from public.operations_configuration_snapshots where shop_id=s) is distinct from c.expected_configuration_version then rejection:='STALE_CONFIGURATION';
  elsif private.business_day_requires_recovery_v1((select started_at from public.business_days where shop_id=s and id=p_day),clock_timestamp()) or exists(select 1 from private.operations_multidevice_close_requests r where r.shop_id=s and r.business_day_id=p_day and r.epoch=p_epoch)
  or not exists(select 1 from private.operations_multidevice_pos_intents pi join private.operations_multidevice_secondary_drafts d on d.shop_id=pi.shop_id and d.business_day_id=pi.business_day_id and d.draft_id=pi.draft_id where pi.shop_id=s and pi.business_day_id=p_day and pi.command_id=c.command_id and d.state='OPEN') then rejection:='VALIDATION_FAILED';
  end if;
 end if;
 reply:=private.tux_ops_protocol_claim_next_v1(p_auth,p_device,p_day,p_epoch);
 if reply->>'commandId' is distinct from c.command_id::text then raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
 if authorized is distinct from true then
  perform private.tux_ops_protocol_reject_command_v1(p_auth,p_device,p_day,p_epoch,c.command_id,'WORKER_NOT_AUTHORIZED');
  return null;
 end if;
 if rejection is not null then
  perform private.tux_ops_protocol_reject_command_v1(p_auth,p_device,p_day,p_epoch,c.command_id,rejection);
  return null;
 end if;
 return reply;
end $$;

create or replace function private.tux_ops_gateway_materialize_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_kind text,p_envelope jsonb,p_digest text,p_plan jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; prior text; result text; ev uuid;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 if p_kind not in ('READY','DONE','POS') then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 ev:=(p_envelope->>'eventId')::uuid;
 if ev is null or p_digest is null or p_digest!~'^[a-f0-9]{64}$' then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');
 perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 if p_kind='READY' then result:=private.tux_ops_materialize_ready_v1(p_auth,p_device,p_day,p_epoch,p_envelope,p_digest,p_plan);
 elsif p_kind='POS' then result:=private.tux_ops_materialize_pos_v1(p_auth,p_device,p_day,p_epoch,p_envelope,p_digest,p_plan);
 else result:=private.tux_ops_materialize_done_v1(p_auth,p_device,p_day,p_epoch,p_envelope,p_digest,p_plan);end if;
 perform set_config('tux.managed_receipt_context',prior,true);
 return result;
exception when others then
 perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);
 raise;
end $$;
create or replace function public.tux_ops_managed_primary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;e bigint;base text[]:=array['dayId','epoch'];
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>1048576 then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 d:=(p_input->>'dayId')::uuid;e:=(p_input->>'epoch')::bigint;
 if e is null then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,e);
 if p_action='CLAIM_READY' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_ready_only_v1(p_auth,p_device,d,e);
 elsif p_action='CLAIM_MANAGED' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_managed_v1(p_auth,p_device,d,e);
 elsif p_action='CLAIM_SETTLEMENT' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_settlement_v1(p_auth,p_device,d,e);
 elsif p_action='MATERIALIZE_READY' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'READY',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'POS',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_DONE' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'DONE',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='CLOSE_STATUS' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_primary_close_status_v1(p_auth,p_device,d,e);
 elsif p_action='CLOSE_FREEZE' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId']) then
  return to_jsonb(private.tux_ops_close_final_freeze_v1(p_auth,p_device,d,e,(p_input->>'sealId')::uuid));
 elsif p_action='CLOSE_VERIFY' and private.tux_ops_gateway_keys_v1(p_input,base||array['sealId','localFenceId','highwater','journalDigest','draftsResolved']) then
  return to_jsonb(private.tux_ops_close_verify_journal_v1(p_auth,p_device,d,e,(p_input->>'sealId')::uuid,(p_input->>'localFenceId')::uuid,(p_input->>'highwater')::bigint,p_input->>'journalDigest',(p_input->>'draftsResolved')::boolean));
 end if;
 raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';
end $$;
create or replace function public.tux_ops_managed_secondary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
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
 elsif p_action='REGISTER_POS_DRAFT' and private.tux_ops_gateway_keys_v1(p_input,base||array['draftId']) then
  return to_jsonb(private.tux_ops_register_pos_draft_v1(p_auth,p_device,d,presence,proof,(p_input->>'draftId')::uuid));
 elsif p_action='RESOLVE_POS_DRAFT' and private.tux_ops_gateway_keys_v1(p_input,base||array['draftId']) then
  return to_jsonb(private.tux_ops_resolve_pos_draft_v1(p_auth,p_device,d,presence,proof,(p_input->>'draftId')::uuid));
 elsif p_action='POS_CONFIGURATION' and private.tux_ops_gateway_keys_v1(p_input,base||array['configurationVersion']) then
  return private.tux_ops_pos_configuration_v1(p_auth,p_device,d,presence,proof,(p_input->>'configurationVersion')::int);
 elsif p_action='SUBMIT_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','configurationVersion','draft','projection']) then
  return private.tux_ops_enqueue_pos_v1(p_auth,p_device,d,presence,proof,(p_input->>'commandId')::uuid,(p_input->>'configurationVersion')::int,p_input->'draft',p_input->'projection');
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

revoke all on function private.tux_ops_resolve_pos_draft_v1(uuid,uuid,uuid,uuid,text,uuid),private.tux_ops_claim_managed_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
commit;
