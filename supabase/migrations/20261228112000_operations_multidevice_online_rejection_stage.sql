-- Primary-only canonical reject outcome, no synthetic order or journal receipt.
-- Deliberately private; gateway must require primary executor's serialized local
-- no-acceptance proof and typed worker scope before it can expose this method.
begin;
create table private.operations_multidevice_online_rejection_outcomes (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 command_kind text not null default 'REJECT_ONLINE_ORDER' check(command_kind='REJECT_ONLINE_ORDER'),
 request_id uuid not null,processing_order_id uuid not null,worker_id uuid not null,
 reason text not null check(length(reason) between 1 and 240),result jsonb not null,
 primary key(shop_id,business_day_id,epoch,command_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
create unique index operations_multidevice_one_confirmed_online_rejection on private.operations_multidevice_online_rejection_outcomes(shop_id,request_id) where result->>'status'='REJECTED';
alter table private.operations_multidevice_online_rejection_outcomes enable row level security;
revoke all on private.operations_multidevice_online_rejection_outcomes from public,anon,authenticated,service_role;
-- Transaction-owned authority, not a caller-controlled GUC. This private
-- row is created and removed in the same typed call; rollback removes it too.
create table private.operations_multidevice_online_rejection_scope (
 transaction_id xid8 primary key,shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,
 device_id uuid not null,command_id uuid not null,request_id uuid not null,processing_order_id uuid not null,worker_id uuid not null,reason text not null
);
alter table private.operations_multidevice_online_rejection_scope enable row level security;
revoke all on private.operations_multidevice_online_rejection_scope from public,anon,authenticated,service_role;
-- Keep the existing 080 modern RPC for unmanaged days. Once a managed
-- capability has existed for this open day, even revocation cannot restore
-- the legacy direct rejection bypass while local writer evidence may exist.
create or replace function public.reject_tux_online_order_request_v2(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid,p_processing_order_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;result jsonb;v_reason text:=btrim(coalesce(p_reason,''));
begin
 if length(v_reason) not between 1 and 240 or v_reason ~ '[[:cntrl:]<>]' then raise exception 'TUX_ONLINE_ORDER_REJECTION_REASON_INVALID';end if;
 s:=private.tux_operations_device_shop_v1(p_auth_user_id,p_device_id);
 if s is null then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 select e.* into w from private.operations_multidevice_writer_epochs e
 join private.operations_multidevice_gateway_capabilities cap on cap.shop_id=e.shop_id and cap.business_day_id=e.business_day_id and cap.epoch=e.epoch
 join public.business_days bd on bd.shop_id=e.shop_id and bd.id=e.business_day_id
 where e.shop_id=s and bd.status='OPEN';
 if w.epoch is not null and exists(select 1 from public.online_order_requests where shop_id=s and id=p_request_id and requested_total_minor is not null)
 and (w.writer_device_id is distinct from p_device_id or not exists(select 1 from private.operations_multidevice_online_rejection_scope rs where rs.transaction_id=pg_current_xact_id() and rs.shop_id=s and rs.business_day_id=w.business_day_id and rs.epoch=w.epoch and rs.device_id=p_device_id and rs.request_id=p_request_id and rs.processing_order_id=p_processing_order_id and rs.reason=v_reason))
 then raise exception 'TUX_MANAGED_ONLINE_REJECTION_FENCED';end if;
 result:=private.reject_tux_online_order_request_authority_v1(p_auth_user_id,p_device_id,p_request_id,p_processing_order_id,v_reason);
 update public.online_order_requests set customer_rejection_reason=v_reason where id=p_request_id and status='REJECTED' and rejection_reason=v_reason and customer_rejection_reason is null;
 return result;
end $$;
revoke all on function public.reject_tux_online_order_request_v2(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reject_tux_online_order_request_v2(uuid,uuid,uuid,uuid,text) to service_role;
create function private.tux_ops_online_rejection_outcome_immutable_v1() returns trigger language plpgsql set search_path=pg_catalog as $$
begin raise exception 'TUX_MANAGED_ONLINE_REJECTION_IMMUTABLE';end $$;
revoke all on function private.tux_ops_online_rejection_outcome_immutable_v1() from public,anon,authenticated,service_role;
create trigger tux_managed_online_rejection_outcome_immutable before update or delete on private.operations_multidevice_online_rejection_outcomes for each row execute function private.tux_ops_online_rejection_outcome_immutable_v1();
create function private.tux_ops_managed_online_rejection_proof_v1(w private.operations_multidevice_writer_epochs,p_command uuid,p_request uuid,p_processing uuid,p_worker uuid,p_reason text,p_status text,p_canonical text) returns jsonb
language sql stable set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('schemaVersion',1,'shopId',w.shop_id,'businessDayId',w.business_day_id,'writerDeviceId',w.writer_device_id,'writerEpoch',w.epoch,'activationId',w.activation_id,'commandId',p_command,'requestId',p_request,'processingOrderId',p_processing,'workerId',p_worker,'reason',p_reason,'status',p_status,'canonicalStatus',p_canonical)
$$;
create function private.tux_ops_reject_managed_online_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_request uuid,p_processing uuid,p_worker uuid,p_reason text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_online_rejection_outcomes%rowtype;req public.online_order_requests%rowtype;outcome jsonb;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_command is null or p_request is null or p_processing is null or p_worker is null or p_reason is null or length(p_reason) not between 1 and 240 or btrim(p_reason)<>p_reason or p_reason~'[[:cntrl:]<>]' then raise exception 'TUX_MANAGED_ONLINE_REJECTION_INVALID';end if;
 select * into r from private.operations_multidevice_online_rejection_outcomes where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.request_id<>p_request or r.processing_order_id<>p_processing or r.worker_id<>p_worker or r.reason<>p_reason then raise exception 'TUX_MANAGED_ONLINE_REJECTION_CONFLICT';end if;
  return r.result;
 end if;
 if w.state<>'OPEN' or not exists(select 1 from public.worker_sessions ws join public.workers worker on worker.shop_id=ws.shop_id and worker.id=ws.worker_id where ws.shop_id=s and ws.business_day_id=p_day and ws.worker_id=p_worker and ws.ended_at is null and worker.active)
 or exists(select 1 from private.operations_multidevice_commands c where c.shop_id=s and c.business_day_id=p_day and c.epoch=p_epoch and c.command_kind='ACCEPT_ONLINE_ORDER' and c.command_input->>'requestId'=p_request::text and c.state in ('CLAIMED','QUEUED'))
 or exists(select 1 from public.orders where shop_id=s and (id=p_processing or idempotency_key=p_request::text))
 then raise exception 'TUX_MANAGED_ONLINE_REJECTION_FENCED';end if;
 select * into req from public.online_order_requests where shop_id=s and id=p_request for update;
 if req.id is null or req.status<>'PROCESSING' or req.requested_total_minor is null or req.processing_device_id is distinct from p_device or req.processing_order_id is distinct from p_processing
 then raise exception 'TUX_MANAGED_ONLINE_REJECTION_FENCED';end if;
 -- V2 is the 080 modern reason-aware authority; never call the legacy v1.
 insert into private.operations_multidevice_online_rejection_scope(transaction_id,shop_id,business_day_id,epoch,device_id,command_id,request_id,processing_order_id,worker_id,reason) values(pg_current_xact_id(),s,p_day,p_epoch,p_device,p_command,p_request,p_processing,p_worker,p_reason);
 outcome:=public.reject_tux_online_order_request_v2(p_auth,p_device,p_request,p_processing,p_reason);
 delete from private.operations_multidevice_online_rejection_scope where transaction_id=pg_current_xact_id();
 if outcome->>'status' is distinct from 'REJECTED' or outcome->>'requestId' is distinct from p_request::text then raise exception 'TUX_MANAGED_ONLINE_REJECTION_INVALID';end if;
 outcome:=private.tux_ops_managed_online_rejection_proof_v1(w,p_command,p_request,p_processing,p_worker,p_reason,'REJECTED','REJECTED');
 insert into private.operations_multidevice_online_rejection_outcomes(shop_id,business_day_id,epoch,command_id,request_id,processing_order_id,worker_id,reason,result)
 values(s,p_day,p_epoch,p_command,p_request,p_processing,p_worker,p_reason,outcome);
 return outcome;
end $$;
-- Explicit authenticated recovery only, never inferred from HTTP failure:
-- under the same lock as actual submit, persist a definitive no-change result
-- so a delayed original request cannot apply after local acceptance is freed.
create function private.tux_ops_reconcile_managed_online_rejection_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_request uuid,p_processing uuid,p_worker uuid,p_reason text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_online_rejection_outcomes%rowtype;req public.online_order_requests%rowtype;res private.online_order_processing_reservations%rowtype;outcome jsonb;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_command is null or p_request is null or p_processing is null or p_worker is null or p_reason is null or length(p_reason) not between 1 and 240 or btrim(p_reason)<>p_reason or p_reason~'[[:cntrl:]<>]' then raise exception 'TUX_MANAGED_ONLINE_REJECTION_INVALID';end if;
 select * into r from private.operations_multidevice_online_rejection_outcomes where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.request_id<>p_request or r.processing_order_id<>p_processing or r.worker_id<>p_worker or r.reason<>p_reason then raise exception 'TUX_MANAGED_ONLINE_REJECTION_CONFLICT';end if;
  return r.result;
 end if;
 if w.state<>'OPEN' or not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=p_worker)
 or exists(select 1 from private.operations_multidevice_commands c where c.shop_id=s and c.business_day_id=p_day and c.epoch=p_epoch and c.command_kind='ACCEPT_ONLINE_ORDER' and c.command_input->>'requestId'=p_request::text and c.state in ('CLAIMED','QUEUED'))
 or exists(select 1 from public.orders where shop_id=s and (id=p_processing or idempotency_key=p_request::text))
 then raise exception 'TUX_MANAGED_ONLINE_REJECTION_FENCED';end if;
 select * into req from public.online_order_requests where shop_id=s and id=p_request for update;
 select * into res from private.online_order_processing_reservations where shop_id=s and request_id=p_request for update;
 if req.id is null or req.status not in ('PENDING','PROCESSING') or req.requested_total_minor is null
 or res.processing_order_id is distinct from p_processing or res.origin_device_id is distinct from p_device
 or (req.status='PROCESSING' and (req.processing_order_id is distinct from p_processing or req.processing_device_id is distinct from p_device))
 then raise exception 'TUX_MANAGED_ONLINE_REJECTION_RECOVERY_UNPROVEN';end if;
 outcome:=private.tux_ops_managed_online_rejection_proof_v1(w,p_command,p_request,p_processing,p_worker,p_reason,'NOT_APPLIED',req.status);
 insert into private.operations_multidevice_online_rejection_outcomes(shop_id,business_day_id,epoch,command_id,request_id,processing_order_id,worker_id,reason,result)
 values(s,p_day,p_epoch,p_command,p_request,p_processing,p_worker,p_reason,outcome);
 return outcome;
end $$;
revoke all on function private.tux_ops_managed_online_rejection_proof_v1(private.operations_multidevice_writer_epochs,uuid,uuid,uuid,uuid,text,text,text),
 private.tux_ops_reconcile_managed_online_rejection_v1(uuid,uuid,uuid,bigint,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.tux_ops_reject_managed_online_v1(uuid,uuid,uuid,bigint,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
commit;
