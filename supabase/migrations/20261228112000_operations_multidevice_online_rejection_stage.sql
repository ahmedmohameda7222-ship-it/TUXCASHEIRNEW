-- Primary-only canonical reject outcome, no synthetic order or journal receipt.
-- Deliberately private; gateway must require primary executor's serialized local
-- no-acceptance proof and typed worker scope before it can expose this method.
begin;
create table private.operations_multidevice_online_rejection_outcomes (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 command_kind text not null default 'REJECT_ONLINE_ORDER' check(command_kind='REJECT_ONLINE_ORDER'),
 request_id uuid not null,processing_order_id uuid not null,worker_id uuid not null,
 reason text not null check(length(reason) between 1 and 240),result jsonb not null,
 primary key(shop_id,business_day_id,epoch,command_id),unique(shop_id,request_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_online_rejection_outcomes enable row level security;
revoke all on private.operations_multidevice_online_rejection_outcomes from public,anon,authenticated,service_role;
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
 outcome:=public.reject_tux_online_order_request_v2(p_auth,p_device,p_request,p_processing,p_reason);
 if outcome->>'status' is distinct from 'REJECTED' or outcome->>'requestId' is distinct from p_request::text then raise exception 'TUX_MANAGED_ONLINE_REJECTION_INVALID';end if;
 insert into private.operations_multidevice_online_rejection_outcomes(shop_id,business_day_id,epoch,command_id,request_id,processing_order_id,worker_id,reason,result)
 values(s,p_day,p_epoch,p_command,p_request,p_processing,p_worker,p_reason,outcome);
 return outcome;
end $$;
revoke all on function private.tux_ops_reject_managed_online_v1(uuid,uuid,uuid,bigint,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
commit;
