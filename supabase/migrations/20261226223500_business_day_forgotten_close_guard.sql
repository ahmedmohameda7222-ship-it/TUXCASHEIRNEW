-- A stale open business day must be explicitly reconciled. Preserve ordinary
-- overnight service, previously committed event replay, and existing history.
-- Evaluate delayed offline orders on their original event timestamp, not sync time.
create or replace function private.business_day_requires_recovery_v1(p_started timestamptz, p_event_at timestamptz)
returns boolean language sql stable strict set search_path=pg_catalog as $$
 select p_event_at-p_started >= interval '12 hours' and (
   p_event_at-p_started >= interval '24 hours' or (
     (p_event_at at time zone 'Africa/Cairo')::date > (p_started at time zone 'Africa/Cairo')::date
     and (p_event_at at time zone 'Africa/Cairo')::time >= time '06:00'
   )
 )
$$;
revoke all on function private.business_day_requires_recovery_v1(timestamptz,timestamptz) from public,anon,authenticated;

create or replace function private.guard_new_order_business_day_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_started timestamptz;
begin
 -- Existing immutable receipt replays are handled by ingestion; preserve older
 -- historical records even if they had been written before this invariant.
 if exists(select 1 from public.orders o where o.id=new.id and o.shop_id=new.shop_id) then return new; end if;
 select d.started_at into v_started from public.business_days d where d.id=new.business_day_id and d.shop_id=new.shop_id;
 if private.business_day_requires_recovery_v1(v_started,new.created_at) then
   raise exception 'TUX_BUSINESS_DAY_RECOVERY_REQUIRED';
 end if;
 return new;
end $$;
revoke all on function private.guard_new_order_business_day_v1() from public,anon,authenticated;
create trigger guard_new_order_business_day_v1 before insert on public.orders
for each row execute function private.guard_new_order_business_day_v1();

-- Workers can still read Purchases for reconciliation. Preserve idempotent
-- receipts for already-committed commands; prohibit only new worker purchases.
create or replace function public.operations_direct_purchase_command_v1(p_auth_user_id uuid,p_device_id uuid,p_shop_id uuid,p_session_id uuid,p_worker_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_actor record; v_started timestamptz;
begin
 select * into v_actor from private.direct_purchase_worker_v1(p_auth_user_id,p_device_id,p_shop_id,p_session_id,p_worker_id);
 select d.started_at into v_started from public.business_days d where d.id=v_actor.business_day_id and d.shop_id=p_shop_id;
 if p_payload->>'type'='purchase.create'
   and not exists(select 1 from private.direct_purchase_commands c where c.shop_id=p_shop_id and c.command_id=p_payload->>'commandId')
   and private.business_day_requires_recovery_v1(v_started,now()) then
   return jsonb_build_object('ok',false,'code','business_day_recovery_required');
 end if;
 return private.direct_purchase_command_v1(v_actor.business_id,p_shop_id,null,p_worker_id,v_actor.actor_name,false,v_actor.business_day_id,p_payload);
end $$;
revoke all on function public.operations_direct_purchase_command_v1(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.operations_direct_purchase_command_v1(uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;

-- Newly recorded manual cash expenses and Operations stock adjustments must
-- follow the same recovery boundary. Historical edits/undo, returns, delivery
-- settlement, and Admin inventory reconciliation remain possible.
create or replace function private.guard_new_operations_activity_day_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_started timestamptz;
begin
 if tg_table_name='expenses' then
   if new.kind<>'MANUAL' or new.created_by_worker_id is null or exists(select 1 from public.expenses e where e.id=new.id and e.shop_id=new.shop_id) then return new; end if;
 elsif tg_table_name='inventory_movements' then
   if new.source_kind<>'OPERATIONS' or new.movement_type not in ('BULK_UNIT_FINISHED','BULK_STOCK_RECEIVED')
     or exists(select 1 from public.inventory_movements m where m.id=new.id and m.shop_id=new.shop_id) then return new; end if;
 else raise exception 'TUX_INVALID_BUSINESS_DAY_GUARD_TABLE';end if;
 select d.started_at into v_started from public.business_days d where d.id=new.business_day_id and d.shop_id=new.shop_id;
 if private.business_day_requires_recovery_v1(v_started,new.created_at) then raise exception 'TUX_BUSINESS_DAY_RECOVERY_REQUIRED'; end if;
 return new;
end $$;
revoke all on function private.guard_new_operations_activity_day_v1() from public,anon,authenticated;
create trigger guard_new_expense_business_day_v1 before insert on public.expenses
for each row execute function private.guard_new_operations_activity_day_v1();
create trigger guard_new_bulk_stock_business_day_v1 before insert on public.inventory_movements
for each row execute function private.guard_new_operations_activity_day_v1();
