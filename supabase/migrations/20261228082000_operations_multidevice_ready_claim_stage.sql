-- Private typed primary claim: reject unsupported first work instead of
-- skipping it, verify current worker/device presence before its first claim.
-- Already claimed work can have durable local evidence; replay exactly even
-- after presence expiry. No public/service grant or route activation.
begin;
create function private.tux_ops_claim_ready_only_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint)
returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
 c private.operations_multidevice_commands%rowtype; reply jsonb; authorized boolean;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if w.state='JOURNAL_VERIFIED' then return null;end if;
 select * into c from private.operations_multidevice_commands
 where shop_id=s and business_day_id=p_day and epoch=p_epoch and state in ('CLAIMED','QUEUED')
 order by case when state='CLAIMED' then 0 else 1 end,admission_no limit 1 for update;
 if c.command_id is null then return null;end if;
 if c.command_kind<>'READY_FOR_PICKUP' then raise exception 'TUX_MULTIDEVICE_TYPED_HANDLER_UNAVAILABLE';end if;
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
 reply:=private.tux_ops_protocol_claim_next_v1(p_auth,p_device,p_day,p_epoch);
 if reply->>'commandId' is distinct from c.command_id::text then raise exception 'TUX_MULTIDEVICE_COMMAND_STATE_INVALID';end if;
 if authorized is distinct from true then
  perform private.tux_ops_protocol_reject_command_v1(p_auth,p_device,p_day,p_epoch,c.command_id,'WORKER_NOT_AUTHORIZED');
  return null;
 end if;
 return reply;
end $$;
revoke all on function private.tux_ops_claim_ready_only_v1(uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
commit;
