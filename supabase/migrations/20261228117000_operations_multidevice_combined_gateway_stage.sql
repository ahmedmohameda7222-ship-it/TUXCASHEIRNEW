-- Compose typed local adapters. No production activation, no generic secondary
-- command admission or direct online rejection before durable local intent.
begin;
create trigger tux_command_identity_local_expense before insert on private.operations_multidevice_local_expense_receipts for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');
create trigger tux_command_identity_purchase before insert on private.operations_multidevice_purchase_receipts for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');
create trigger tux_command_identity_purchase_rejection before insert on private.operations_multidevice_purchase_rejections for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');
create trigger tux_command_identity_local_delivery before insert on private.operations_multidevice_local_delivery_receipts for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');
create trigger tux_command_identity_online_rejection before insert on private.operations_multidevice_online_rejection_outcomes for each row execute function private.tux_ops_register_command_identity_v1('DYNAMIC');
create trigger tux_command_identity_prepared_close before insert on private.operations_multidevice_prepared_recovery_outcomes for each row execute function private.tux_ops_register_command_identity_v1('CLOSE_PREPARED_EMPTY');
create or replace function public.tux_ops_managed_primary_close_readback_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint) returns jsonb
language sql security definer set search_path=pg_catalog,public,private as $$ select coalesce(private.tux_ops_primary_final_close_outcome_v1(p_auth,p_device,p_day,p_epoch),private.tux_ops_prepared_final_close_outcome_v1(p_auth,p_device,p_day,p_epoch)) $$;
create or replace function public.tux_ops_managed_primary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;e bigint;base text[]:=array['dayId','epoch'];
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>1048576 then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 d:=(p_input->>'dayId')::uuid;e:=(p_input->>'epoch')::bigint;
 if e is null then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 perform private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,e);
 if p_action='MATERIALIZE_LOCAL_EXPENSE' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','kind','intent','envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_local_expense_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,p_input->>'kind',p_input->'intent',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_LOCAL_DELIVERY' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','kind','intent','configurationVersion','expectedRevision','envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_managed_delivery_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,p_input->>'kind',p_input->'intent',(p_input->>'configurationVersion')::int,(p_input->>'expectedRevision')::bigint,p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='LOCAL_POS_CONFIG'  and private.tux_ops_gateway_keys_v1(p_input,base||array['configurationVersion']) then
  return private.tux_ops_local_pos_config_v1(p_auth,p_device,d,e,(p_input->>'configurationVersion')::int);
 elsif p_action='MATERIALIZE_LOCAL_POS' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','draft','projection','envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_local_pos_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,p_input->'draft',p_input->'projection',p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='MATERIALIZE_LOCAL_DONE' and private.tux_ops_gateway_keys_v1(p_input,base||array['commandId','orderId','configurationVersion','expectedOrderRevision','envelope','payloadDigest','plan']) then
  return to_jsonb(private.tux_ops_materialize_local_done_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,(p_input->>'orderId')::uuid,(p_input->>'configurationVersion')::int,(p_input->>'expectedOrderRevision')::bigint,p_input->'envelope',p_input->>'payloadDigest',p_input->'plan'));
 elsif p_action='CLAIM_READY' and private.tux_ops_gateway_keys_v1(p_input,base) then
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
