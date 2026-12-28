-- Active prepared-day write context. All actual economic operations still use
-- their typed canonical validators. Scope is private transaction identity, not
-- a renderer claim. Production activation remains disabled.
begin;
create table private.operations_multidevice_active_write_context (
 xid xid8 primary key,shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,device_id uuid not null,
 action text not null,event_id uuid,payload_digest text,worker_id uuid,command_id uuid,seal_id uuid
);
alter table private.operations_multidevice_active_write_context enable row level security;
revoke all on private.operations_multidevice_active_write_context from public,anon,authenticated,service_role;
create or replace function private.tux_ops_prepared_day_write_fence_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare olds uuid;news uuid;expected text;ctx private.operations_multidevice_prepared_recovery_context%rowtype;ac private.operations_multidevice_active_write_context%rowtype;wire jsonb;purchase jsonb;
begin
 if tg_op<>'INSERT' then olds:=(to_jsonb(old)->>tg_argv[0])::uuid;end if;
 if tg_op<>'DELETE' then news:=(to_jsonb(new)->>tg_argv[0])::uuid;end if;
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id in (olds,news)) then
  if tg_table_schema='public' and tg_table_name='worker_sessions' and tg_op='INSERT' then
   expected:=jsonb_build_object('shopId',new.shop_id,'dayId',new.business_day_id,'workerId',new.worker_id,'sessionId',new.id,'deviceId',new.device_id,'startedAt',new.started_at)::text;
   if current_setting('tux.prepared_initial_attendance_context',true) is not distinct from expected and new.ended_at is null then return new;end if;
  end if;
  if tg_table_schema='public' and ((tg_table_name='reconciliations' and tg_op='INSERT') or (tg_table_name='business_days' and tg_op='UPDATE')) then
   select * into ctx from private.operations_multidevice_prepared_recovery_context where xid=pg_current_xact_id() and shop_id=new.shop_id and business_day_id=news;
   if ctx.xid is not null and exists(select 1 from private.operations_multidevice_open_intents where shop_id=ctx.shop_id and business_day_id=ctx.business_day_id and activation_id=ctx.activation_id) then
    if tg_table_name='reconciliations' then
     if new.id=ctx.reconciliation_id and new.created_by_worker_id=ctx.worker_id and new.created_at=ctx.ended_at then return new;end if;
    elsif tg_table_name='business_days' then
     if old.id=new.id and old.shop_id=new.shop_id and old.status='OPEN' and new.status='CLOSED' and new.ended_at=ctx.ended_at and new.ended_by_worker_id=ctx.worker_id and new.close_idempotency_key=ctx.close_key and old.last_allocated_display_order_no=0 and (to_jsonb(new)-array['status','ended_at','ended_by_worker_id','close_idempotency_key'])=(to_jsonb(old)-array['status','ended_at','ended_by_worker_id','close_idempotency_key']) and exists(select 1 from public.reconciliations where id=ctx.reconciliation_id and shop_id=ctx.shop_id and business_day_id=ctx.business_day_id and created_by_worker_id=ctx.worker_id and created_at=ctx.ended_at) then return new;end if;
    end if;
   end if;
  end if;
  -- Activated prepared days accept only an exact transaction-scoped typed
  -- materialization or sealed close. No generic legacy/owner bypass.
  select * into ac from private.operations_multidevice_active_write_context where xid=pg_current_xact_id() and business_day_id=coalesce(news,olds);
  if ac.xid is not null and tg_op<>'DELETE' and (olds is null or olds=news) and exists(select 1 from private.operations_multidevice_activation_outcomes a join private.operations_multidevice_gateway_capabilities cap on cap.shop_id=a.shop_id and cap.business_day_id=a.business_day_id and cap.epoch=a.epoch where a.shop_id=ac.shop_id and a.business_day_id=ac.business_day_id and a.epoch=ac.epoch and cap.revoked_at is null) then
   if ac.event_id is not null and tg_table_schema='public' and to_jsonb(new)->>'shop_id'=ac.shop_id::text and tg_table_name in ('orders','expenses','inventory_movements','business_days') then
    wire:=nullif(current_setting('tux.managed_receipt_context',true),'')::jsonb;
    if wire is not null and wire->>'shopId'=ac.shop_id::text and wire->>'dayId'=ac.business_day_id::text and wire->>'epoch'=ac.epoch::text and wire->>'deviceId'=ac.device_id::text and wire->>'eventId'=ac.event_id::text and wire->>'digest'=ac.payload_digest then
     if tg_table_name<>'business_days' then return new;
     elsif tg_op='UPDATE' and old.status='OPEN' and new.status='OPEN' and old.id=new.id and old.shop_id=new.shop_id and new.last_allocated_display_order_no between old.last_allocated_display_order_no and old.last_allocated_display_order_no+1 and (to_jsonb(new)-'last_allocated_display_order_no')=(to_jsonb(old)-'last_allocated_display_order_no') then return new;end if;
    end if;
   elsif ac.action='RECORD_PRIMARY_PURCHASE' and tg_op='INSERT' then
    purchase:=nullif(current_setting('tux.managed_purchase_context',true),'')::jsonb;
    if purchase is not null and purchase->>'shopId'=ac.shop_id::text and purchase->>'dayId'=ac.business_day_id::text and purchase->>'epoch'=ac.epoch::text and purchase->>'deviceId'=ac.device_id::text and purchase->>'workerId'=ac.worker_id::text and purchase->>'commandId'=ac.command_id::text then
     if tg_table_schema='public' and tg_table_name='inventory_movements' then
      if new.shop_id=ac.shop_id and new.worker_id=ac.worker_id and new.command_id::text=ac.command_id::text and new.movement_type='PURCHASE_RECEIPT' and new.reserved_delta_micros=0 and new.quantity_delta_micros>0 then return new;end if;
     elsif tg_table_schema='private' and tg_table_name='direct_purchase_payments' then
      if new.actor_worker_id=ac.worker_id and new.amount_minor>0 and new.reverses_id is null and new.return_id is null and exists(select 1 from private.direct_purchases p where p.id=new.purchase_id and p.shop_id=ac.shop_id and p.actor_worker_id=ac.worker_id) then return new;end if;
     end if;
    end if;
   elsif ac.action='CLOSE_FINALIZE' and tg_table_schema='public' and to_jsonb(new)->>'shop_id'=ac.shop_id::text and exists(select 1 from private.operations_multidevice_writer_epochs w where w.shop_id=ac.shop_id and w.business_day_id=ac.business_day_id and w.epoch=ac.epoch and w.state='JOURNAL_VERIFIED' and w.seal_id=ac.seal_id) then
    if tg_table_name='reconciliations' and tg_op='INSERT' then
     if new.created_by_worker_id=ac.worker_id then return new;end if;
    elsif tg_table_name='worker_sessions' and tg_op='UPDATE' then
     if old.ended_at is null and new.ended_at is not null and new.ended_at>=old.started_at and (to_jsonb(new)-'ended_at')=(to_jsonb(old)-'ended_at') then return new;end if;
    elsif tg_table_name='business_days' and tg_op='UPDATE' then
     if old.status='OPEN' and new.status='CLOSED' and new.ended_at is not null and new.ended_by_worker_id=ac.worker_id and new.close_idempotency_key='multidevice-close:'||ac.command_id::text and (to_jsonb(new)-array['status','ended_at','ended_by_worker_id','close_idempotency_key'])=(to_jsonb(old)-array['status','ended_at','ended_by_worker_id','close_idempotency_key']) then return new;end if;
    end if;
   end if;
  end if;
  raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';
 end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;

create or replace function private.tux_ops_prepared_receipt_fence_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;ctx private.operations_multidevice_active_write_context%rowtype;
begin
 d:=(new.envelope_json->>'businessDayId')::uuid;
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id=d) then
  select * into ctx from private.operations_multidevice_active_write_context where xid=pg_current_xact_id() and shop_id=new.shop_id and business_day_id=d and event_id=new.event_id and payload_digest=new.payload_sha256;
  if ctx.xid is null or not exists(select 1 from private.operations_multidevice_activation_outcomes a where a.shop_id=ctx.shop_id and a.business_day_id=ctx.business_day_id and a.epoch=ctx.epoch and a.device_id=ctx.device_id) then raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';end if;
 end if;return new;
end $$;
-- Encapsulate the previously exposed service-only dispatcher as a private
-- implementation. The outer wrapper supplies transient authority only for the
-- exact typed action; it never broadens the inner business validation.
alter function public.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb) set schema private;
alter function private.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb) rename to tux_ops_managed_primary_gateway_inner_v1;
revoke all on function private.tux_ops_managed_primary_gateway_inner_v1(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.tux_ops_managed_primary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;e bigint;s uuid;ev uuid;payload_digest text;result jsonb;active boolean;
begin
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>1048576 then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
 d:=(p_input->>'dayId')::uuid;e:=(p_input->>'epoch')::bigint;
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,e);
 active:=exists(select 1 from private.operations_multidevice_activation_outcomes where shop_id=s and business_day_id=d and epoch=e and device_id=p_device);
 if p_action='RECORD_PRIMARY_PURCHASE' and private.tux_ops_gateway_keys_v1(p_input,array['dayId','epoch','commandId','workerId','workerSessionId','journalHighwater','journalDigest','input','expectedUnitFactors']) then
  if active then insert into private.operations_multidevice_active_write_context(xid,shop_id,business_day_id,epoch,device_id,action,worker_id,command_id) values(pg_current_xact_id(),s,d,e,p_device,p_action,(p_input->>'workerId')::uuid,(p_input->>'commandId')::uuid);end if;
  result:=private.tux_ops_record_primary_purchase_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,(p_input->>'workerId')::uuid,(p_input->>'workerSessionId')::uuid,(p_input->>'journalHighwater')::bigint,p_input->>'journalDigest',p_input->'input',p_input->'expectedUnitFactors');
 elsif p_action='ACK_PRIMARY_PURCHASE_SYNC' and private.tux_ops_gateway_keys_v1(p_input,array['dayId','epoch','commandId','proof']) then result:=to_jsonb(private.tux_ops_ack_primary_purchase_sync_v1(p_auth,p_device,d,e,(p_input->>'commandId')::uuid,p_input->'proof'));
 else
  if active and p_action in ('MATERIALIZE_READY','MATERIALIZE_DONE','MATERIALIZE_POS','MATERIALIZE_LOCAL_POS','MATERIALIZE_LOCAL_DONE','MATERIALIZE_LOCAL_EXPENSE','MATERIALIZE_LOCAL_DELIVERY') then
   ev:=(p_input#>>'{envelope,eventId}')::uuid;payload_digest:=p_input->>'payloadDigest';
   if ev is null or payload_digest is null or payload_digest!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_GATEWAY_INVALID';end if;
   insert into private.operations_multidevice_active_write_context(xid,shop_id,business_day_id,epoch,device_id,action,event_id,payload_digest) values(pg_current_xact_id(),s,d,e,p_device,p_action,ev,payload_digest);
  end if;
  result:=private.tux_ops_managed_primary_gateway_inner_v1(p_auth,p_device,p_action,p_input);
 end if;
 delete from private.operations_multidevice_active_write_context where xid=pg_current_xact_id();
 return result;
end $$;
revoke all on function public.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb) to service_role;
alter function public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb) set schema private;
alter function private.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb) rename to tux_ops_managed_secondary_gateway_inner_v1;
revoke all on function private.tux_ops_managed_secondary_gateway_inner_v1(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.tux_ops_managed_secondary_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d uuid;s uuid;p private.operations_multidevice_presence%rowtype;w private.operations_multidevice_writer_epochs%rowtype;result jsonb;
begin
 if p_action='CLOSE_FINALIZE' and jsonb_typeof(p_input)='object' then
  d:=(p_input->>'dayId')::uuid;
  s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,d,null);
  if exists(select 1 from private.operations_multidevice_activation_outcomes a join public.business_days bd on bd.shop_id=a.shop_id and bd.id=a.business_day_id where a.shop_id=s and a.business_day_id=d and bd.status='OPEN') then
   p:=private.tux_ops_presence_verify_v1(p_auth,p_device,d,(p_input->>'presenceId')::uuid,p_input->>'proofDigest');
   select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=d and state='JOURNAL_VERIFIED' and seal_id=(p_input->>'sealId')::uuid for share;
   if w.epoch is null then raise exception 'TUX_MULTIDEVICE_CLOSE_NOT_VERIFIED';end if;
   insert into private.operations_multidevice_active_write_context(xid,shop_id,business_day_id,epoch,device_id,action,worker_id,command_id,seal_id) values(pg_current_xact_id(),s,d,w.epoch,w.writer_device_id,'CLOSE_FINALIZE',p.worker_id,(p_input->>'commandId')::uuid,w.seal_id);
  end if;
 end if;
 result:=private.tux_ops_managed_secondary_gateway_inner_v1(p_auth,p_device,p_action,p_input);
 delete from private.operations_multidevice_active_write_context where xid=pg_current_xact_id();
 return result;
end $$;
revoke all on function public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb) to service_role;
commit;
