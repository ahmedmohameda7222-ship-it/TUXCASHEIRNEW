-- Private typed Ready transport stage: one atomic canonical materialization,
-- journal registration and queue acknowledgment. No route/grant/activation.
begin;
create function private.tux_ops_materialize_ready_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_envelope jsonb,p_digest text,p_plan jsonb
) returns text language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
 c private.operations_multidevice_commands%rowtype; v_command_id uuid; v_event_id uuid; seq bigint;
 result text;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if jsonb_typeof(p_envelope) is distinct from 'object' or jsonb_typeof(p_plan) is distinct from 'object'
 or p_digest is null or p_digest!~'^[0-9a-f]{64}$'
 or p_envelope->>'writerProtocolVersion' is distinct from '1'
 or p_envelope->>'writerEpoch' is distinct from p_epoch::text
 or p_envelope->>'writerDeviceId' is distinct from p_device::text
 or p_envelope->>'shopId' is distinct from s::text or p_envelope->>'businessDayId' is distinct from p_day::text
 or p_envelope->>'eventType' is distinct from 'ORDER_READY_FOR_PICKUP'
 or p_envelope->>'aggregateType' is distinct from 'ORDER'
 or p_envelope#>>'{payload,eventType}' is distinct from 'ORDER_READY_FOR_PICKUP'
 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 begin
  v_command_id:=(p_envelope->>'secondaryCommandId')::uuid;
  v_event_id:=(p_envelope->>'eventId')::uuid;
  seq:=(p_envelope->>'writerSequence')::bigint;
 exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end;
 if v_command_id is null or v_event_id is null or seq is null or seq not between 1 and 1000000
 then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 select * into c from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and private.operations_multidevice_commands.command_id=v_command_id for update;
 if c.command_id is null or c.state not in ('CLAIMED','ACKNOWLEDGED') or c.command_kind<>'READY_FOR_PICKUP'
 or c.command_input is distinct from jsonb_build_object('orderId',p_envelope->>'aggregateId')
 or p_envelope#>>'{payload,order,id}' is distinct from c.command_input->>'orderId'
 or p_envelope#>>'{payload,transition,workerId}' is distinct from c.requester_worker_id::text
 or p_envelope#>>'{payload,transition,revision}' is distinct from (c.expected_order_revision+1)::text
 or not exists(select 1 from private.operations_multidevice_presence pr where pr.id=c.requester_presence_id
 and pr.shop_id=s and pr.business_day_id=p_day and pr.device_id=c.requester_device_id
 and pr.worker_id=c.requester_worker_id and pr.proof_digest is not null and pr.credential_digest is not null)
 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 -- Already-admitted commands may have committed locally before logout or PIN
 -- rotation; never invalidate immutable receipt evidence due to later expiry.
 -- The future claim broker must fence new work before its first claim.
 if c.state='ACKNOWLEDGED' and c.receipt_ids is distinct from array[v_event_id]
 then raise exception 'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH';end if;
 if w.state='JOURNAL_VERIFIED' and c.state<>'ACKNOWLEDGED'
 then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 -- Trusted future Edge derives the canonical plan from the deep parser and
 -- hashes exact stable JSON, including writer metadata. No client plan/digest
 -- is accepted. Owner-review override is never used for ordinary Ready.
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_envelope,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,v_event_id);
 return private.tux_ops_protocol_ack_command_v1(p_auth,p_device,p_day,p_epoch,v_command_id,array[v_event_id]);
end $$;
revoke all on function private.tux_ops_materialize_ready_v1(uuid,uuid,uuid,bigint,jsonb,text,jsonb) from public,anon,authenticated,service_role;
commit;
