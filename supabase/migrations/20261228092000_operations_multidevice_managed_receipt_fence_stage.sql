-- A managed capability cannot fall back to V1 receipt insertion, including
-- after revocation. Typed gateway sets a transaction-scoped exact receipt
-- authorization only for its validated private Ready/Done materializers.
begin;
create function private.tux_ops_managed_receipt_fence_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid; w private.operations_multidevice_writer_epochs%rowtype; expected text;
begin
 d:=(new.envelope_json->>'businessDayId')::uuid;
 if d is null then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||new.shop_id::text,0));
 select e.* into w from private.operations_multidevice_writer_epochs e
 join private.operations_multidevice_gateway_capabilities c on c.shop_id=e.shop_id and c.business_day_id=e.business_day_id and c.epoch=e.epoch
 where e.shop_id=new.shop_id and e.business_day_id=d for share of e,c;
 if w.epoch is null then return new;end if;
 expected:=jsonb_build_object('shopId',new.shop_id,'dayId',d,'epoch',w.epoch,'deviceId',w.writer_device_id,'eventId',new.event_id,'digest',new.payload_sha256)::text;
 if current_setting('tux.managed_receipt_context',true) is distinct from expected
 or new.envelope_json->>'writerProtocolVersion' is distinct from '1'
 or new.envelope_json->>'writerEpoch' is distinct from w.epoch::text
 or new.envelope_json->>'writerDeviceId' is distinct from w.writer_device_id::text
 or new.envelope_json->>'eventId' is distinct from new.event_id::text
 then raise exception 'TUX_MULTIDEVICE_LEGACY_RECEIPT_FENCED';end if;
 return new;
end $$;
revoke all on function private.tux_ops_managed_receipt_fence_v1() from public,anon,authenticated,service_role;
create trigger tux_managed_receipt_fence before insert on public.operations_sync_event_receipts for each row execute function private.tux_ops_managed_receipt_fence_v1();

create function private.tux_ops_gateway_materialize_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_kind text,p_envelope jsonb,p_digest text,p_plan jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; prior text; result text; ev uuid;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 if p_kind not in ('READY','DONE') then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 ev:=(p_envelope->>'eventId')::uuid;
 if ev is null or p_digest is null or p_digest!~'^[a-f0-9]{64}$' then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');
 perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 if p_kind='READY' then result:=private.tux_ops_materialize_ready_v1(p_auth,p_device,p_day,p_epoch,p_envelope,p_digest,p_plan);
 else result:=private.tux_ops_materialize_done_v1(p_auth,p_device,p_day,p_epoch,p_envelope,p_digest,p_plan);end if;
 perform set_config('tux.managed_receipt_context',prior,true);
 return result;
exception when others then
 perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);
 raise;
end $$;
revoke all on function private.tux_ops_gateway_materialize_v1(uuid,uuid,uuid,bigint,text,jsonb,text,jsonb) from public,anon,authenticated,service_role;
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
 elsif p_action='CLAIM_SETTLEMENT' and private.tux_ops_gateway_keys_v1(p_input,base) then
  return private.tux_ops_claim_settlement_v1(p_auth,p_device,d,e);
 elsif p_action='MATERIALIZE_READY' and private.tux_ops_gateway_keys_v1(p_input,base||array['envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_gateway_materialize_v1(p_auth,p_device,d,e,'READY',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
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
commit;
