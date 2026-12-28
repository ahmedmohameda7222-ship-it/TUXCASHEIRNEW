-- An exact durable negative result is separate from all economic receipts.
-- Only the verified primary can attest a rolled back typed POS validation.
-- A replay returns the same immutable identity; ambiguous I/O is never rejection.
begin;
create table private.operations_multidevice_negative_receipts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 rejection_id uuid not null unique,server_input_digest text not null check(server_input_digest~'^[0-9a-f]{64}$'),
 reason text not null check(reason in ('VALIDATION_FAILED','STALE_CONFIGURATION','STOCK_UNAVAILABLE','BUSINESS_DAY_RECOVERY_REQUIRED','WORKER_NOT_AUTHORIZED')),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id,epoch,command_id),
 foreign key(shop_id,business_day_id,epoch,command_id) references private.operations_multidevice_commands(shop_id,business_day_id,epoch,command_id) on delete restrict
);
alter table private.operations_multidevice_negative_receipts enable row level security;
revoke all on private.operations_multidevice_negative_receipts from public,anon,authenticated,service_role;
create function private.tux_ops_ack_negative_pos_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_rejection uuid,p_digest text,p_reason text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;c private.operations_multidevice_commands%rowtype;r private.operations_multidevice_negative_receipts%rowtype;
begin
 if p_command is null or p_rejection is null or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or p_reason is null or p_reason not in ('VALIDATION_FAILED','STALE_CONFIGURATION','STOCK_UNAVAILABLE','BUSINESS_DAY_RECOVERY_REQUIRED','WORKER_NOT_AUTHORIZED') then raise exception 'TUX_MULTIDEVICE_NEGATIVE_INVALID';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 perform private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command for update;
 if c.command_id is null or c.command_kind<>'PLACE_ORDER' or c.input_digest is distinct from p_digest then raise exception 'TUX_MULTIDEVICE_NEGATIVE_INVALID';end if;
 if exists(select 1 from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and secondary_command_id=p_command)
 or exists(select 1 from public.operations_sync_event_receipts where shop_id=s and envelope_json->>'businessDayId'=p_day::text and envelope_json->>'secondaryCommandId'=p_command::text) then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 select * into r from private.operations_multidevice_negative_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.rejection_id<>p_rejection or r.server_input_digest<>p_digest or r.reason<>p_reason or c.state<>'REJECTED' or c.rejected_reason<>p_reason then raise exception 'TUX_MULTIDEVICE_NEGATIVE_CONFLICT';end if;
 else
  if c.state<>'CLAIMED' then raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
  perform private.tux_ops_protocol_reject_command_v1(p_auth,p_device,p_day,p_epoch,p_command,p_reason);
  insert into private.operations_multidevice_negative_receipts(shop_id,business_day_id,epoch,command_id,rejection_id,server_input_digest,reason) values(s,p_day,p_epoch,p_command,p_rejection,p_digest,p_reason);
 end if;
 return jsonb_build_object('state','REJECTED','commandId',p_command,'rejectionId',p_rejection,'serverInputDigest',p_digest,'reason',p_reason);
end $$;
revoke all on function private.tux_ops_ack_negative_pos_v1(uuid,uuid,uuid,bigint,uuid,uuid,text,text) from public,anon,authenticated,service_role;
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
 elsif p_action='REJECT_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','rejectionId','serverInputDigest','reason']) then
  return private.tux_ops_ack_negative_pos_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,(p_input->>'rejectionId')::uuid,p_input->>'serverInputDigest',p_input->>'reason');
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
commit;
