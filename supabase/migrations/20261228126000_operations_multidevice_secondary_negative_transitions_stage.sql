-- Exact durable rejection for conclusively uncommitted Ready/Done commands.
-- Existing immutable POS receipts and service-only gateway contract preserved.
begin;
create or replace function private.tux_ops_ack_negative_pos_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_rejection uuid,p_digest text,p_reason text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;c private.operations_multidevice_commands%rowtype;r private.operations_multidevice_negative_receipts%rowtype;
begin
 if p_command is null or p_rejection is null or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or p_reason is null or p_reason not in ('VALIDATION_FAILED','STALE_CONFIGURATION','STOCK_UNAVAILABLE','BUSINESS_DAY_RECOVERY_REQUIRED','WORKER_NOT_AUTHORIZED') then raise exception 'TUX_MULTIDEVICE_NEGATIVE_INVALID';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 perform private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command for update;
 if c.command_id is null or c.command_kind not in ('PLACE_ORDER','READY_FOR_PICKUP','MARK_DONE') or c.input_digest is distinct from p_digest then raise exception 'TUX_MULTIDEVICE_NEGATIVE_INVALID';end if;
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
commit;
