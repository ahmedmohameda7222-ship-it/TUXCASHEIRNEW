-- New delivery orders carry a canonical settlement policy; historical ledger
-- and old pending outbox transitions retain their previous behavior.
alter table public.orders add column dispatched_at timestamptz;
alter table public.orders add column delivery_settlement_deferred boolean not null default false;
alter table public.orders add constraint delivery_dispatch_shape_ck check(dispatched_at is null or order_type_behavior_snapshot='DELIVERY');
alter table public.order_status_events drop constraint order_status_events_event_type_check;
alter table public.order_status_events add constraint order_status_events_event_type_check
check(event_type in ('PLACED','DISPATCHED','MARKED_DONE','DONE_UNDONE','CANCELLED','DELIVERY_RETURNED'));

create function private.initialize_delivery_settlement_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
 new.delivery_settlement_deferred := new.order_type_behavior_snapshot='DELIVERY' and new.status='ACTIVE' and new.configuration_version is not null;
 return new;
end $$;
revoke all on function private.initialize_delivery_settlement_v2() from public,anon,authenticated,service_role;
create trigger initialize_delivery_settlement_v2 before insert on public.orders for each row execute function private.initialize_delivery_settlement_v2();

create function private.assert_delivery_transition_v2(p_shop uuid,p_envelope jsonb,p_plan jsonb) returns void language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_type text:=p_envelope->>'eventType';v_order public.orders%rowtype;v_id uuid;v_dispatched timestamptz;v_from text;
begin
 v_id:=(p_envelope#>>'{payload,order,id}')::uuid;
 v_from:=p_envelope#>>'{payload,transition,fromStatus}';
 select * into v_order from public.orders where shop_id=p_shop and id=v_id for update;
 if not found then raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';end if;
 v_dispatched:=(p_envelope#>>'{payload,order,lifecycle,dispatchedAt}')::timestamptz;
 if v_type='ORDER_DISPATCHED' then
  if v_order.order_type_behavior_snapshot<>'DELIVERY' or v_order.status<>'ACTIVE' or v_order.dispatched_at is not null
   or v_dispatched is null or v_dispatched is distinct from (p_envelope#>>'{payload,transition,at}')::timestamptz
   or p_envelope#>>'{payload,transition,toStatus}' is distinct from 'ACTIVE'
   or p_envelope#>>'{payload,order,status}' is distinct from 'ACTIVE'
   or jsonb_typeof(p_envelope#>'{payload,inventoryMovements}') is distinct from 'array'
   or jsonb_array_length(p_envelope#>'{payload,inventoryMovements}')<>0
   or p_envelope#>'{payload,deliveryFailedExpense}' is distinct from 'null'::jsonb
   or jsonb_array_length(p_plan->'mutations')<>2
   or exists(select 1 from jsonb_array_elements(p_plan->'mutations') m where m->>'table' not in ('orders','order_status_events'))
  then raise exception 'TUX_DELIVERY_DISPATCH_INVALID';end if;
 else
  if v_order.dispatched_at is distinct from v_dispatched then raise exception 'TUX_DELIVERY_DISPATCH_INVALID';end if;
  if v_order.delivery_settlement_deferred and v_type='ORDER_MARKED_DONE' and v_order.dispatched_at is null then raise exception 'TUX_DELIVERY_DISPATCH_REQUIRED';end if;
  if v_order.dispatched_at is not null and v_type='ORDER_CANCELLED' then raise exception 'TUX_DELIVERY_DISPATCH_INVALID';end if;
  if v_type='DELIVERY_RETURNED' then
   if v_order.order_type_behavior_snapshot<>'DELIVERY' or (v_from='ACTIVE' and v_order.dispatched_at is null)
    or p_envelope#>>'{payload,deliveryFailedExpense,kind}' is distinct from 'DELIVERY_FAILED'
    or p_envelope#>>'{payload,deliveryFailedExpense,orderId}' is distinct from v_id::text
    or not exists(select 1 from jsonb_array_elements(p_plan->'mutations') m where m->>'table'='expenses' and m#>>'{row,kind}'='DELIVERY_FAILED' and m#>>'{row,order_id}'=v_id::text)
   then raise exception 'TUX_DELIVERY_RETURN_INVALID';end if;
  end if;
 end if;
end $$;
revoke all on function private.assert_delivery_transition_v2(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function private.assert_order_terminal_inventory_set_v1(
  p_shop_id uuid,
  p_order_id uuid,
  p_event_type text,
  p_envelope jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $terminal_inventory_set$
declare
  v_expected_movement_type text;
  v_mismatch boolean;
begin
  if p_shop_id is null
     or p_order_id is null
     or jsonb_typeof(p_envelope #> '{payload,inventoryMovements}') is distinct from 'array' then
    raise exception 'TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH';
  end if;

  if p_event_type = 'ORDER_MARKED_DONE' then
    v_expected_movement_type := 'ORDER_CONSUMPTION';
  elsif p_event_type = 'ORDER_CANCELLED' then
    if p_envelope #>> '{payload,transition,foodPrepared}' = 'true'
       and p_envelope #>> '{payload,transition,stockRestored}' = 'false' then
      v_expected_movement_type := 'ORDER_CONSUMPTION';
    elsif p_envelope #>> '{payload,transition,foodPrepared}' = 'false'
       and p_envelope #>> '{payload,transition,stockRestored}' = 'true' then
      v_expected_movement_type := 'ORDER_RESERVATION_RELEASE';
    else
      raise exception 'TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH';
    end if;
  elsif p_event_type = 'DELIVERY_RETURNED' then
    v_expected_movement_type := case when p_envelope#>>'{payload,transition,fromStatus}'='ACTIVE' then 'ORDER_CONSUMPTION' else null end;
  else
    raise exception 'TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH';
  end if;

  begin
    with canonical as (
      select
        m.inventory_item_id,
        sum(m.reserved_delta_micros) as reserved_micros
      from public.inventory_movements m
      where m.shop_id = p_shop_id
        and m.order_id = p_order_id
      group by m.inventory_item_id
      having coalesce(sum(m.reserved_delta_micros), 0) <> 0
    ),
    submitted as (
      select
        (movement.value ->> 'itemId')::uuid as inventory_item_id,
        movement.value ->> 'movementType' as movement_type,
        (movement.value ->> 'quantityDeltaMicros')::numeric as quantity_micros,
        coalesce((movement.value ->> 'reservedDeltaMicros')::numeric, 0) as reserved_micros
      from jsonb_array_elements(p_envelope #> '{payload,inventoryMovements}') movement
      where movement.value ->> 'movementType' in (
        'ORDER_CONSUMPTION',
        'ORDER_RESERVATION_RELEASE'
      )
    )
    select
      exists (
        select 1
        from canonical c
        full join submitted s using (inventory_item_id)
        where c.inventory_item_id is null
           or s.inventory_item_id is null
           or c.reserved_micros <= 0
           or s.movement_type is distinct from v_expected_movement_type
           or s.reserved_micros is distinct from -c.reserved_micros
           or (
             v_expected_movement_type = 'ORDER_CONSUMPTION'
             and s.quantity_micros is distinct from -c.reserved_micros
           )
           or (
             v_expected_movement_type = 'ORDER_RESERVATION_RELEASE'
             and s.quantity_micros is distinct from 0::numeric
           )
           or v_expected_movement_type is null
      )
      or (
        select count(*) <> count(distinct s.inventory_item_id)
        from submitted s
      )
    into v_mismatch;

    if coalesce(v_mismatch, false) then
      raise exception 'TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH';
    end if;
  exception
    when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH';
  end;
end;
$terminal_inventory_set$;


create or replace function public.ingest_tux_operations_materialization_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_sha256 text,
  p_plan jsonb
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $operations_materialization$
declare
  v_event_id uuid;
  v_shop_id uuid;
  v_idempotency_key text;
  v_event_type text;
  v_payload_version integer;
  v_order_id uuid;
  v_existing public.operations_sync_event_receipts%rowtype;
  v_mutation jsonb;
  v_inventory_item_id uuid;
begin
  if jsonb_typeof(p_envelope) <> 'object' or jsonb_typeof(p_plan) <> 'object' then
    raise exception 'TUX_SYNC_PROTOCOL_INVALID';
  end if;

  v_event_id := (p_envelope ->> 'eventId')::uuid;
  v_shop_id := (p_envelope ->> 'shopId')::uuid;
  v_idempotency_key := p_envelope ->> 'idempotencyKey';
  v_event_type := p_envelope ->> 'eventType';
  v_payload_version := (p_envelope ->> 'payloadVersion')::integer;

  if v_payload_version <> 1
     or v_idempotency_key is null
     or btrim(v_idempotency_key) = ''
     or length(coalesce(p_payload_sha256, '')) <> 64 then
    raise exception 'TUX_SYNC_PROTOCOL_INVALID';
  end if;

  if p_plan ->> 'eventId' <> v_event_id::text
     or p_plan ->> 'shopId' <> v_shop_id::text
     or p_plan ->> 'idempotencyKey' <> v_idempotency_key
     or p_plan ->> 'eventType' <> v_event_type then
    raise exception 'TUX_SYNC_PLAN_IDENTITY_MISMATCH';
  end if;

  if not exists (
    select 1
    from public.shop_memberships membership
    join public.devices device
      on device.shop_id = membership.shop_id
     and device.auth_user_id = membership.auth_user_id
    where membership.shop_id = v_shop_id
      and membership.auth_user_id = p_auth_user_id
      and membership.role = 'OPERATIONS_DEVICE'
      and membership.active
      and device.id = p_device_id
      and device.auth_user_id = p_auth_user_id
      and device.active
  ) then
    raise exception 'TUX_DEVICE_NOT_AUTHORIZED';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('receipt:' || v_shop_id::text || ':' || v_event_id::text, 0)
  );
  perform pg_advisory_xact_lock(
    hashtextextended(
      'aggregate:' || v_shop_id::text || ':' || coalesce(p_envelope ->> 'aggregateType', '') || ':' ||
      coalesce(p_envelope ->> 'aggregateId', ''),
      0
    )
  );

  select * into v_existing
  from public.operations_sync_event_receipts
  where event_id = v_event_id
     or (shop_id = v_shop_id and idempotency_key = v_idempotency_key)
  order by case when event_id = v_event_id then 0 else 1 end
  limit 1;

  if found then
    if v_existing.event_id = v_event_id
       and v_existing.shop_id = v_shop_id
       and v_existing.idempotency_key = v_idempotency_key
       and v_existing.event_type = v_event_type
       and v_existing.payload_version = v_payload_version
       and v_existing.payload_sha256 = p_payload_sha256 then
      return 'REPLAY';
    end if;
    raise exception 'TUX_PROTOCOL_CONFLICT';
  end if;

  if jsonb_typeof(p_plan -> 'mutations') <> 'array' then
    raise exception 'TUX_SYNC_PLAN_INVALID';
  end if;

  if v_event_type in (
    'ORDER_DISPATCHED',
    'ORDER_MARKED_DONE',
    'ORDER_DONE_UNDONE',
    'ORDER_CANCELLED',
    'DELIVERY_RETURNED'
  ) then
    perform private.assert_order_transition_precondition_v1(
      v_shop_id,
      p_envelope
    );
    perform private.assert_delivery_transition_v2(v_shop_id,p_envelope,p_plan);
  end if;

  if v_event_type = 'ORDER_PLACED' then perform private.assert_pos_delivery_fee_v2(v_shop_id,p_envelope);end if;

  if v_event_type in ('ORDER_MARKED_DONE', 'ORDER_CANCELLED', 'DELIVERY_RETURNED') then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_terminal_inventory_set_v1(
      v_shop_id,
      v_order_id,
      v_event_type,
      p_envelope
    );
  end if;

  if v_event_type = 'ORDER_DONE_UNDONE' then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_inventory_undo_reversal_set_v1(
      v_shop_id,
      v_order_id,
      p_envelope
    );
  end if;

  if v_event_type = 'ORDER_CANCELLED'
     and p_envelope #>> '{payload,transition,foodPrepared}' = 'false'
     and p_envelope #>> '{payload,transition,stockRestored}' = 'true' then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_inventory_cancel_restock_set_v1(
      v_shop_id,
      v_order_id,
      p_envelope
    );
  end if;

  for v_inventory_item_id in
    select distinct
      (mutation.value #>> '{row,inventory_item_id}')::uuid as inventory_item_id
    from jsonb_array_elements(p_plan -> 'mutations') mutation(value)
    where mutation.value ->> 'table' = 'inventory_movements'
      and mutation.value #>> '{row,inventory_item_id}' is not null
    order by inventory_item_id
  loop
    perform pg_advisory_xact_lock(
      hashtextextended(
        'tux-inventory:' || v_shop_id::text || ':' || v_inventory_item_id::text,
        0
      )
    );
  end loop;

  for v_mutation in select value from jsonb_array_elements(p_plan -> 'mutations') loop
    if v_mutation -> 'row' ? 'shop_id'
       and v_mutation #>> '{row,shop_id}' <> v_shop_id::text then
      raise exception 'TUX_SYNC_MUTATION_SHOP_MISMATCH';
    end if;
    perform private.assert_tux_online_order_materialization_origin(
      p_device_id,
      v_shop_id,
      v_mutation
    );
    perform private.apply_tux_remote_mutation(v_mutation);
  end loop;

  if v_event_type = 'ORDER_PLACED' then
    perform private.assert_operations_placement_inventory_requirements_v1(
      v_shop_id,
      p_envelope
    );
  end if;

  if v_event_type in ('ORDER_MARKED_DONE', 'ORDER_CANCELLED', 'DELIVERY_RETURNED') then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_inventory_reservations_settled_v1(
      v_shop_id,
      v_order_id
    );
  end if;

  insert into public.operations_sync_event_receipts(
    event_id,
    shop_id,
    idempotency_key,
    event_type,
    payload_version,
    payload_sha256,
    envelope_json
  ) values (
    v_event_id,
    v_shop_id,
    v_idempotency_key,
    v_event_type,
    v_payload_version,
    p_payload_sha256,
    p_envelope
  );

  update public.devices
     set last_seen_at = now()
   where id = p_device_id and shop_id = v_shop_id and auth_user_id = p_auth_user_id;

  return 'APPLIED';
end;
$operations_materialization$;


create or replace function private.materialize_finance_sale_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private, extensions
as $$
declare
  v_business_id uuid;
  v_worker_id uuid;
  v_account_id uuid;
  v_payload jsonb;
  v_fingerprint text;
begin
  if new.allocated_minor <= 0 or exists(select 1 from public.orders o where o.id=new.order_id and o.shop_id=new.shop_id and o.delivery_settlement_deferred) then
    return new;
  end if;

  -- Resolve an actual worker and a current explicit payment-to-account mapping.
  -- Reject retroactive attribution if mapping was created or changed after the
  -- payment's original event timestamp.
  select bs.business_id, o.operator_worker_id, m.finance_account_id
    into v_business_id, v_worker_id, v_account_id
  from public.orders o
  join public.business_shops bs on bs.shop_id = o.shop_id
  join public.payment_method_finance_accounts m
    on m.business_id = bs.business_id
   and m.shop_id = new.shop_id
   and m.payment_method_id = new.payment_method_id
   and m.active
   and new.created_at >= m.updated_at
  join public.finance_accounts a
    on a.business_id = m.business_id and a.id = m.finance_account_id
   and a.active and (a.shop_id is null or a.shop_id = new.shop_id)
  where o.id = new.order_id and o.shop_id = new.shop_id
  limit 1;

  if v_account_id is null or v_worker_id is null then
    return new; -- unmapped or historical: reconciliation gap, never inferred
  end if;

  v_payload := jsonb_build_object(
    'sourceKind','PAYMENT',
    'sourceId',new.id,
    'movementType','SALE',
    'shopId',new.shop_id,
    'accountId',v_account_id,
    'allocatedMinor',new.allocated_minor,
    'workerId',v_worker_id
  );
  v_fingerprint := encode(extensions.digest(convert_to(v_payload::text,'UTF8'),'sha256'),'hex');

  insert into public.finance_movements(
    business_id,shop_id,finance_account_id,movement_type,amount_minor,
    command_id,command_effect,request_fingerprint,
    actor_employee_id,actor_worker_id,source_kind,source_id,source_effect
  ) values (
    v_business_id,new.shop_id,v_account_id,'SALE',new.allocated_minor,
    'plan7:payment:'||new.id::text,'PRIMARY',v_fingerprint,
    null,v_worker_id,'PAYMENT',new.id::text,'SALE'
  ) on conflict do nothing;

  return new;
exception when others then
  -- Operational payment capture has priority. Surface unmaterialized payments
  -- in reconciliation reports rather than roll back Operations.
  raise warning 'TUX_FINANCE_SALE_MATERIALIZATION_GAP: %', SQLSTATE;
  return new;
end;
$$;


-- Local order payment snapshots are expected tender until delivery settlement.
-- Persist each actual transition's finance effect; immutable history remains.
create table private.delivery_payment_settlement_effects (
 payment_id uuid not null references public.payments(id),
 operational_revision bigint not null,
 finance_account_id uuid not null references public.finance_accounts(id),
 finance_movement_id uuid not null unique references public.finance_movements(id),
 amount_minor bigint not null check(amount_minor<>0),
 primary key(payment_id,operational_revision)
);
revoke all on private.delivery_payment_settlement_effects from public,anon,authenticated,service_role;

create function private.materialize_delivery_settlement_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private,extensions as $$
declare v_payment public.payments%rowtype;v_business uuid;v_account uuid;v_amount bigint;v_last bigint;
 v_prior_count bigint;v_move uuid;v_source text;v_source_id text;v_type text;v_effect text;
begin
 if not new.delivery_settlement_deferred or old.status=new.status or (old.status<>'DONE' and new.status<>'DONE') then return new;end if;
 -- A manual posted refund and a full lifecycle reversal must not both debit the same tender.
 if old.status='DONE' and new.status<>'DONE' and exists(
   select 1 from public.admin_order_refunds r where r.shop_id=new.shop_id and r.order_id=new.id and r.state='POSTED'
 ) then raise exception 'TUX_DELIVERY_SETTLEMENT_REFUND_CONFLICT';end if;
 select bs.business_id into v_business from public.business_shops bs where bs.shop_id=new.shop_id;
 for v_payment in select * from public.payments where shop_id=new.shop_id and order_id=new.id and allocated_minor>0 order by id loop
  select count(*),coalesce(sum(amount_minor),0) into v_prior_count,v_last from private.delivery_payment_settlement_effects where payment_id=v_payment.id;
  v_amount:=case when new.status='DONE' then v_payment.allocated_minor-v_last else -v_last end;
  if v_amount=0 then continue;end if;
  -- Undo/redo must use the exact original account, not today's mapping.
  if v_prior_count>0 then
    select finance_account_id into v_account from private.delivery_payment_settlement_effects where payment_id=v_payment.id order by operational_revision limit 1;
  else
    select m.finance_account_id into v_account from public.payment_method_finance_accounts m join public.finance_accounts a
    on a.id=m.finance_account_id and a.business_id=m.business_id
    where m.business_id=v_business and m.shop_id=new.shop_id and m.payment_method_id=v_payment.payment_method_id
     and m.active and a.active and (a.shop_id is null or a.shop_id=new.shop_id)
     and coalesce(new.done_at,now())>=m.updated_at;
  end if;
  if v_account is null then continue;end if; -- report existing unmapped payment gap, never infer
  v_move:=gen_random_uuid();v_type:=case when v_amount>0 then 'SALE' else 'REFUND' end;
  v_source:=case when v_prior_count=0 and v_amount>0 then 'PAYMENT' else 'DELIVERY_SETTLEMENT' end;
  v_source_id:=case when v_source='PAYMENT' then v_payment.id::text else v_payment.id::text||':'||new.operational_revision::text end;
  v_effect:=case when v_amount>0 then 'SALE' else 'REVERSAL' end;
  insert into public.finance_movements(id,business_id,shop_id,finance_account_id,movement_type,amount_minor,command_id,command_effect,request_fingerprint,
   actor_employee_id,actor_worker_id,source_kind,source_id,source_effect)
  values(v_move,v_business,new.shop_id,v_account,v_type,v_amount,
   'delivery-settlement:'||v_payment.id||':'||new.operational_revision,'PRIMARY',
   encode(extensions.digest(convert_to(jsonb_build_array(new.id,v_payment.id,new.operational_revision,v_amount,v_account)::text,'UTF8'),'sha256'),'hex'),
   null,new.operator_worker_id,v_source,v_source_id,v_effect);
  insert into private.delivery_payment_settlement_effects(payment_id,operational_revision,finance_account_id,finance_movement_id,amount_minor)
   values(v_payment.id,new.operational_revision,v_account,v_move,v_amount);
 end loop;
 return new;
end $$;
revoke all on function private.materialize_delivery_settlement_v2() from public,anon,authenticated,service_role;
create trigger materialize_delivery_settlement_v2 after update of status on public.orders
for each row execute function private.materialize_delivery_settlement_v2();

create function private.guard_unsettled_delivery_refund_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
 if (tg_op='INSERT' or new.state='POSTED') and exists(select 1 from public.orders o where o.id=new.order_id and o.shop_id=new.shop_id and o.delivery_settlement_deferred and o.status<>'DONE') then
  raise exception 'TUX_DELIVERY_SETTLEMENT_UNSETTLED';end if;
 return new;
end $$;
revoke all on function private.guard_unsettled_delivery_refund_v2() from public,anon,authenticated,service_role;
create trigger guard_unsettled_delivery_refund_v2 before insert or update of state on public.admin_order_refunds
for each row execute function private.guard_unsettled_delivery_refund_v2();

-- Only settlement owns recognition. Payment allocations still retain the original
-- expected tender for operational details and historical compatibility.
create view private.recognized_order_payments_v2 as
select p.*,case when o.delivery_settlement_deferred then o.done_at else o.created_at end recognized_at
from public.payments p join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
where not o.delivery_settlement_deferred or o.status='DONE';
revoke all on private.recognized_order_payments_v2 from public,anon,authenticated,service_role;
create index orders_deferred_delivery_done_idx on public.orders(shop_id,done_at) where delivery_settlement_deferred and status='DONE';

create or replace function public.admin_finance_report_query_v2(
  p_actor_employee_id uuid,
  p_shop_ids uuid[],
  p_area text,
  p_start_date date,
  p_end_date date,
  p_page_limit integer,
  p_offset integer,
  p_source text,
  p_context jsonb
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_shop_id uuid;
  v_authorized boolean;
  v_subject jsonb;
  v_rows jsonb;
  v_summary jsonb;
  v_area text:=p_area;
begin
  if p_shop_ids is null or cardinality(p_shop_ids)=0 or cardinality(p_shop_ids)>50
    or (select count(distinct x) from unnest(p_shop_ids) x)<>cardinality(p_shop_ids)
    or p_start_date is null or p_end_date is null
    or p_end_date<p_start_date or p_end_date-p_start_date>730
    or p_page_limit not between 1 and 100 or p_offset not between 0 and 20000
    or (p_source is not null and p_source not in ('POS','ONLINE'))
    or (p_source is not null and v_area not in ('sales','payments','products','customers','delivery','tax','refunds','shop-comparison','loyalty','promotions'))
    or v_area not in ('sales','profit','products','inventory-consumption',
      'waste','theoretical-variance','margin-variance','purchasing',
      'customers','payments','expenses','staff','delivery','refunds',
      'tax','end-day','bank-cash','shop-comparison',
      'loyalty','promotions','segments','attendance') then
    return jsonb_build_object('ok',false,'code','report_filters_invalid');
  end if;

  if p_context is null or jsonb_typeof(p_context)<>'object'
      or exists (select 1 from jsonb_object_keys(p_context) k where k not in
        ('orderTypeId','paymentMethodId','workerId','employeeId','customerId',
         'productId','categoryId','promotionId','supplierId','deliveryZoneId','status'))
      or (p_context<>'{}'::jsonb and v_area not in
        ('sales','payments','products','customers','delivery','tax','refunds',
         'shop-comparison','loyalty','promotions','purchasing','staff','attendance','segments'))
      or (v_area='purchasing' and (p_context - 'supplierId' - 'status') <> '{}'::jsonb)
      or (v_area in ('staff','attendance') and
           (p_context - 'workerId' - 'employeeId' - 'status') <> '{}'::jsonb)
      or (v_area='segments' and (p_context - 'customerId') <> '{}'::jsonb)
  then return jsonb_build_object('ok',false,'code','report_context_invalid'); end if;

  foreach v_shop_id in array p_shop_ids loop
    select a.business_id,a.authorized into v_business_id,v_authorized
    from public.resolve_admin_authorization_v1(
      p_actor_employee_id,v_shop_id,'reports.view') a;
    if not coalesce(v_authorized,false) or v_business_id is null then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    if not exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop_id,
        private.plan7_report_required_permission_v1(v_area)) a where a.authorized
    ) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    if not private.plan7_report_context_allowed_v1(
      p_actor_employee_id,v_shop_id,p_context) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
  end loop;

  with facts as (
    select p.id::text source_id,p.shop_id,p.recognized_at occurred_at,
      'payment'::text source_kind,p.payment_method_label_snapshot label,
      p.allocated_minor::numeric amount_minor,1::bigint quantity,
      o.source order_source,
      case when v_area='profit' and p.allocated_minor>0
        and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
        then private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
        else false end cost_missing
    from private.recognized_order_payments_v2 p
    join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where v_area in ('sales','profit','payments','shop-comparison')
      and p.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      and (p_context->>'paymentMethodId' is null or p.payment_method_id::text=p_context->>'paymentMethodId')
    union all
    select r.id::text,r.shop_id,r.created_at,
      'refund',r.reason_label_snapshot,
      -r.amount_minor::numeric,-1::bigint,o.source,false
    from public.admin_order_refunds r
    join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
    where v_area in ('sales','profit','refunds','shop-comparison')
      and r.business_id=v_business_id and r.shop_id=any(p_shop_ids)
      and r.state='POSTED' and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      and (p_context->>'paymentMethodId' is null or r.payment_id in
        (select pay.id from public.payments pay where pay.shop_id=r.shop_id
           and pay.payment_method_id::text=p_context->>'paymentMethodId'))
    union all
    select oi.id::text,oi.shop_id,o.created_at,'order-item',
      oi.product_name_snapshot,
      (oi.unit_price_minor::numeric*oi.quantity),oi.quantity::bigint,
      o.source,false
    from public.order_items oi
    join public.orders o on o.id=oi.order_id and o.shop_id=oi.shop_id
    where v_area='products' and oi.shop_id=any(p_shop_ids)
      and o.status in ('ACTIVE','DONE')
      and exists (
        select 1 from private.recognized_order_payments_v2 paid
        where paid.shop_id=oi.shop_id and paid.order_id=oi.order_id
          and paid.allocated_minor>0
      )
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      and (p_context->>'productId' is null or oi.product_id::text=p_context->>'productId')
      and (p_context->>'categoryId' is null or exists (
        select 1 from public.products prod where prod.shop_id=oi.shop_id
        and prod.id=oi.product_id and prod.category_id::text=p_context->>'categoryId'))
    union all
    select m.id::text,m.shop_id,m.created_at,'inventory-movement',
      coalesce(i.name,m.movement_type),
      case when m.unit_cost_minor is not null then
        round(case when v_area='profit'
          then m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
          else -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000 end)
        else null::numeric end,
      m.quantity_delta_micros::bigint,null::text,
      m.unit_cost_minor is null
    from public.inventory_movements m
    left join public.inventory_items i on i.id=m.inventory_item_id
      and i.shop_id=m.shop_id
    where m.shop_id=any(p_shop_ids)
      and ((v_area in ('inventory-consumption','profit')
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL'))
        or (v_area='waste' and m.movement_type='WASTE')
        or (v_area='theoretical-variance'
             and m.movement_type in ('STOCKTAKE_ADJUSTMENT','ADMIN_ADJUSTMENT'))
        or (v_area='margin-variance'
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')))
    union all
    select po.id::text,po.shop_id,po.created_at,'purchase-order',
      coalesce(po.reference,po.status),null::numeric,1::bigint,null::text,true
    from public.purchase_orders po
    where v_area='purchasing' and po.business_id=v_business_id
      and po.shop_id=any(p_shop_ids)
      and (p_context->>'supplierId' is null or po.supplier_id::text=p_context->>'supplierId')
      and (p_context->>'status' is null or po.status=p_context->>'status')
    union all
    select o.id::text,o.shop_id,o.created_at,'customer-order',
      coalesce(o.customer_name_snapshot,'Customer order'),
      o.total_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='customers' and o.shop_id=any(p_shop_ids)
      and o.customer_contact_id is not null
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select o.id::text,o.shop_id,o.created_at,'delivery-order',
      coalesce(o.delivery_zone_label_snapshot,'Delivery'),
      o.final_delivery_fee_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='delivery' and o.shop_id=any(p_shop_ids)
      and o.order_type_behavior_snapshot='DELIVERY'
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select o.id::text,o.shop_id,o.created_at,'tax-service',
      'Tax and service charge',
      (o.tax_minor+o.service_charge_minor)::numeric,1::bigint,o.source,false
    from public.orders o where v_area='tax' and o.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select ar.id::text,ar.shop_id,ar.created_at,'return',
      concat('Merchandise return: ',ar.reason_label_snapshot),
      null::numeric,1::bigint,o.source,false
    from public.admin_order_returns ar
    join public.orders o on o.id=ar.order_id and o.shop_id=ar.shop_id
    where v_area='refunds' and ar.business_id=v_business_id
      and ar.shop_id=any(p_shop_ids) and ar.state='POSTED'
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select l.id::text,l.shop_id,l.created_at,'loyalty-event',
      concat('Loyalty: ',l.event_type),
      l.monetary_value_minor::numeric,l.points_delta::bigint,
      o.source,false
    from public.loyalty_ledger l
    left join public.orders o on o.id=l.order_id and o.shop_id=l.shop_id
    where v_area='loyalty' and l.business_id=v_business_id
      and l.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select u.id::text,u.shop_id,u.created_at,'promotion-use',
      concat('Promotion usage: ',u.event_type),
      null::numeric,u.usage_delta::bigint,o.source,false
    from public.promotion_usage_ledger u
    left join public.orders o on o.id=u.order_id and o.shop_id=u.shop_id
    where v_area='promotions' and u.business_id=v_business_id
      and u.shop_id=any(p_shop_ids)
      and (p_context->>'promotionId' is null or u.promotion_id::text=p_context->>'promotionId')
      and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
    union all
    select cs.id::text,cc.shop_id,cs.assigned_at,'customer-segment',
      concat('Segment: ',cs.segment_key),
      null::numeric,1::bigint,null::text,false
    from public.customer_segments cs
    join lateral (
      select c.shop_id,c.id from public.customer_contacts c
      where c.canonical_customer_id=cs.canonical_customer_id
        and c.shop_id=any(p_shop_ids)
      order by c.shop_id limit 1
    ) cc on true
    where v_area='segments' and cs.business_id=v_business_id
      and (p_context->>'customerId' is null or cc.id::text=p_context->>'customerId')
      and p_source is null
    union all
    select ae.id::text,ae.shop_id,ae.occurred_at,'attendance-event',
      concat('Attendance: ',coalesce(w.display_name,'Worker'),' / ',ae.event_type),
      null::numeric,1::bigint,null::text,false
    from public.attendance_events ae
    left join public.workers w on w.id=ae.worker_id and w.shop_id=ae.shop_id
    where v_area in ('staff','attendance') and ae.business_id=v_business_id
      and ae.shop_id=any(p_shop_ids) and p_source is null
      and (p_context->>'workerId' is null or ae.worker_id::text=p_context->>'workerId')
      and (p_context->>'employeeId' is null or ae.employee_id::text=p_context->>'employeeId')
      and (p_context->>'status' is null or ae.event_type=p_context->>'status')
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'bank-fee',
      'Bank/settlement provider fee',fm.amount_minor::numeric,
      1::bigint,null::text,false
    from public.finance_movements fm
    where v_area in ('expenses','profit') and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids) and fm.movement_type='BANK_FEE'
    union all
    select e.id::text,e.shop_id,
      coalesce(details.expense_date::timestamp at time zone 'Africa/Cairo',
               e.created_at) as occurred_at,
      'expense',
      e.description,(-e.amount_minor)::numeric,1::bigint,null::text,false
    from public.expenses e
    -- PRIMARY KEY (shop_id,expense_id) guarantees no fan-out per expense.
    -- DATE is Cairo-local midnight; legacy rows retain posted-at Cairo-day fallback.
    left join public.admin_expense_finance_details details
      on details.shop_id=e.shop_id and details.expense_id=e.id
      and details.business_id=v_business_id
    where v_area in ('expenses','profit') and e.shop_id=any(p_shop_ids)
      and e.kind='MANUAL' and e.deleted_at is null
    union all
    select sp.staff_payment_record_id::text,sp.shop_id,sp.created_at,
      'staff-payment','Staff payment',
      -sp.paid_amount_minor::numeric,1::bigint,null::text,false
    from public.staff_payment_expense_events sp
    where v_area in ('expenses','staff','profit')
      and sp.business_id=v_business_id and sp.shop_id=any(p_shop_ids)
      and (p_context->>'employeeId' is null or sp.employee_id::text=p_context->>'employeeId')
      and p_context->>'workerId' is null and p_context->>'status' is null
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'finance-movement',
      fm.movement_type,fm.amount_minor::numeric,1::bigint,null::text,false
    from public.finance_movements fm
    where v_area='bank-cash' and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids)
    union all
    select z.id::text,z.shop_id,z.finalized_at,'financial-z',
      'Finalized Z',nullif(z.snapshot->>'estimatedOperatingProfitMinor','')::numeric,
      1::bigint,null::text,
      (z.snapshot->>'estimatedOperatingProfitMinor') is null
    from public.end_day_financial_snapshots z
    where v_area='end-day' and z.business_id=v_business_id
      and z.shop_id=any(p_shop_ids)
  ),
  scoped as (
    select f.* from facts f
    where f.occurred_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and f.occurred_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
  ),
  aggregate as (
    select count(*) event_count,coalesce(sum(amount_minor),0) total_minor,
      count(*) filter(where cost_missing) incomplete_cost_events,
      coalesce(sum(quantity),0) total_quantity
    from scoped
  ),
  page as (
    select f.source_id,f.shop_id,f.occurred_at,f.source_kind,f.label,
      f.amount_minor,f.quantity,f.order_source,f.cost_missing
    from scoped f
    order by f.occurred_at desc,f.source_id desc
    limit p_page_limit offset p_offset
  )
  select
    jsonb_build_object(
      'eventCount',a.event_count,
      'orderCount',(
        select count(*) from public.orders o
        where o.shop_id=any(p_shop_ids)
          and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
          and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
          and (p_source is null or o.source=p_source)
      and (p_context='{}'::jsonb or private.plan7_report_order_context_v1(o.shop_id,o.id,p_context))
      ),
      'totalAmountMinor',
        case when a.incomplete_cost_events>0
          and v_area in ('profit','inventory-consumption','waste','margin-variance')
          then null else a.total_minor end,
      'totalQuantity',a.total_quantity,'incompleteCostEvents',a.incomplete_cost_events,
      'coverageNote',
        case when v_area='profit' and a.incomplete_cost_events>0 then
          'Verified historical recipe and consumption coverage is incomplete; operating profit is unavailable'
        when v_area='profit' then
          'Calendar estimate: sales by order date; recorded consumption and refunds by event date; expenses by recorded accounting date for current reports. Use End Day for business-shift totals.'
        when v_area='margin-variance' then
          'Recorded inventory cost movements only; theoretical margin baseline unavailable'
        when v_area='theoretical-variance' then
          'Stocktake/adjustment movements, not inferred theoretical usage'
        when v_area='purchasing' then
          'Order count only; received cost requires authoritative receipt valuation'
        when v_area='refunds' then
          'Posted returns are shown as events, not additional cash refunds'
        when v_area='promotions' then
          'Usage events are counted without inventing discount valuation'
        when v_area='segments' then
          'Only canonical customers with a contact in an authorized shop are included'
        else null end),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.source_id,'shopId',p.shop_id,'occurredAt',p.occurred_at,
      'sourceKind',p.source_kind,'label',p.label,
      'amountMinor',p.amount_minor,'quantity',p.quantity,
      'orderSource',p.order_source,'costMissing',p.cost_missing)
      order by p.occurred_at desc,p.source_id desc) from page p),'[]'::jsonb)
  into v_summary,v_rows from aggregate a;

  return jsonb_build_object('ok',true,'area',v_area,
    'fromDate',p_start_date,'toDate',p_end_date,
    'shopIds',p_shop_ids,'source',p_source,
    'summary',v_summary,'rows',v_rows,
    'nextOffset',case when jsonb_array_length(v_rows)=p_page_limit
      then p_offset+p_page_limit else null end);
end;
$$;

create or replace function public.finance_day_report_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_business_day_id uuid
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_authorized boolean;
  v_day public.business_days%rowtype;
  v_orders bigint;
  v_gross bigint;
  v_discounts bigint;
  v_tax bigint;
  v_service bigint;
  v_delivery bigint;
  v_pos bigint;
  v_online bigint;
  v_allocated bigint;
  v_refunds bigint;
  v_cash bigint;
  v_cash_refunds bigint;
  v_expenses bigint;
  v_staff_expenses bigint;
  v_bank_fees bigint;
  v_cogs bigint;
  v_missing bigint;
  v_waste bigint;
  v_unmapped bigint;
  v_adjustments bigint;
  v_breakdown jsonb;
  v_reconciliations jsonb;
  v_recon_missing bigint;
begin
  select a.business_id,a.authorized into v_business_id,v_authorized
  from public.resolve_admin_authorization_v1(
    p_actor_employee_id,p_shop_id,'finance.view') a;
  if not coalesce(v_authorized,false) or v_business_id is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  select * into v_day from public.business_days
  where shop_id=p_shop_id and id=p_business_day_id;
  if not found then return jsonb_build_object('ok',false,'code','finance_day_not_found'); end if;

  select count(*),coalesce(sum(o.total_minor) filter(where not o.delivery_settlement_deferred or o.status='DONE'),0),coalesce(sum(o.discount_minor) filter(where not o.delivery_settlement_deferred or o.status='DONE'),0),
    coalesce(sum(o.tax_minor) filter(where not o.delivery_settlement_deferred or o.status='DONE'),0),coalesce(sum(o.service_charge_minor) filter(where not o.delivery_settlement_deferred or o.status='DONE'),0),
    coalesce(sum(o.final_delivery_fee_minor) filter(where not o.delivery_settlement_deferred or o.status='DONE'),0),
    count(*) filter(where o.source='POS'),
    count(*) filter(where o.source='ONLINE')
  into v_orders,v_gross,v_discounts,v_tax,v_service,v_delivery,v_pos,v_online
  from public.orders o where o.shop_id=p_shop_id and o.business_day_id=v_day.id;

  select coalesce(sum(p.allocated_minor),0),
    coalesce(sum(p.allocated_minor) filter(where p.logic_type_snapshot='CASH'),0)
  into v_allocated,v_cash
  from private.recognized_order_payments_v2 p join public.orders o
    on o.shop_id=p.shop_id and o.id=p.order_id
  where o.shop_id=p_shop_id and o.business_day_id=v_day.id;

  select coalesce(sum(r.amount_minor),0),
    coalesce(sum(r.amount_minor) filter(where p.logic_type_snapshot='CASH'),0)
  into v_refunds,v_cash_refunds
  from public.admin_order_refunds r
  join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
  join public.payments p on p.id=r.payment_id and p.shop_id=r.shop_id
  where r.business_id=v_business_id and r.shop_id=p_shop_id
    and o.business_day_id=v_day.id and r.state='POSTED';

  select coalesce(sum(e.amount_minor),0) into v_expenses
  from public.expenses e
  where e.shop_id=p_shop_id and e.business_day_id=v_day.id
    and e.kind='MANUAL' and e.deleted_at is null;

  select coalesce(sum(s.paid_amount_minor),0) into v_staff_expenses
  from public.staff_payment_expense_events s
  where s.business_id=v_business_id and s.shop_id=p_shop_id
    and s.created_at>=v_day.started_at
    and s.created_at<coalesce(v_day.ended_at,now());

  -- Provider fees are expenses, not transfers. Recognize fees on ledger posting
  -- within the business-day window without rewriting settled money movements.
  select coalesce(sum(-fm.amount_minor),0)::bigint into v_bank_fees
  from public.finance_movements fm
  where fm.business_id=v_business_id and fm.shop_id=p_shop_id
    and fm.movement_type='BANK_FEE'
    and fm.created_at>=v_day.started_at
    and fm.created_at<coalesce(v_day.ended_at,now());

  select count(*) filter(where m.unit_cost_minor is null),
    coalesce(round(sum(-m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000)),0)::bigint,
    coalesce(round(sum(
      case when m.movement_type='WASTE'
        then -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
        else 0 end
    )),0)::bigint
  into v_missing,v_cogs,v_waste
  from public.inventory_movements m
  where m.shop_id=p_shop_id and m.business_day_id=v_day.id
    and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL','WASTE');
  -- Count distinct paid sales with unverified historical recipe/consumption
  -- coverage, in addition to recorded movements lacking valuation.
  v_missing:=v_missing+(
    select count(*) from public.orders o
    where o.shop_id=p_shop_id and o.business_day_id=v_day.id
      and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
      and exists(select 1 from private.recognized_order_payments_v2 p where p.shop_id=o.shop_id and p.order_id=o.id and p.allocated_minor>0)
      and private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
  );
  -- Waste is an expense-like exception, not consumption COGS.
  select coalesce(round(sum(-m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000)),0)::bigint
  into v_cogs from public.inventory_movements m
  where m.shop_id=p_shop_id and m.business_day_id=v_day.id
    and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL');

  select count(*) into v_unmapped
  from private.recognized_order_payments_v2 p
  join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
  where o.shop_id=p_shop_id and o.business_day_id=v_day.id
    and p.allocated_minor>0 and not exists(
      select 1 from public.finance_movements fm
      where fm.business_id=v_business_id and fm.shop_id=p_shop_id
        and fm.source_kind='PAYMENT' and fm.source_id=p.id::text
        and fm.source_effect='SALE');

  select coalesce(jsonb_object_agg(label,minor), '{}'::jsonb)
  into v_breakdown from (
    select p.payment_method_label_snapshot as label,
      sum(p.allocated_minor)::bigint as minor
    from private.recognized_order_payments_v2 p join public.orders o
      on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=p_shop_id and o.business_day_id=v_day.id
    group by p.payment_method_label_snapshot
  ) breakdown;

  select coalesce(jsonb_agg(jsonb_build_object(
    'cashierWorkerId',r.cashier_worker_id,
    'expectedMinor',r.expected_minor,'actualMinor',r.actual_minor,
    'varianceMinor',r.variance_minor,'reason',r.variance_reason,
    'postedAt',r.posted_at) order by r.posted_at,r.id),'[]'::jsonb)
  into v_reconciliations from public.cashier_reconciliations r
  where r.business_id=v_business_id and r.shop_id=p_shop_id
    and r.business_day_id=v_day.id;

  -- A cashier who handled only opening float or cash movements also requires
  -- a count; not just cash-payment operators. The canonical expectation list
  -- includes each real cash drawer with activity for the Operations day.
  select count(*) into v_recon_missing
  from jsonb_array_elements(
    coalesce(public.finance_cashier_expectations_v1(
      p_actor_employee_id,p_shop_id,v_day.id)->'cashiers','[]'::jsonb)
  ) as c(value)
  where (c.value->>'reconciled')::boolean is distinct from true;

  select coalesce(sum(a.amount_minor),0) into v_adjustments
  from public.financial_adjustments a
  join public.end_day_financial_snapshots z on z.id=a.snapshot_id
  where z.business_id=v_business_id and z.shop_id=p_shop_id
    and z.business_day_id=v_day.id;

  return jsonb_build_object(
    'ok',true,'reportKind','X','shopId',p_shop_id,'businessDayId',v_day.id,
    'businessDayStatus',v_day.status,'startedAt',v_day.started_at,
    'endedAt',v_day.ended_at,'orderCount',v_orders,
    'grossOrderTotalMinor',v_gross,'discountMinor',v_discounts,
    'taxMinor',v_tax,'serviceChargeMinor',v_service,
    'deliveryFeeMinor',v_delivery,'posOrderCount',v_pos,
    'onlineOrderCount',v_online,'allocatedPaymentsMinor',v_allocated,
    'postedRefundsMinor',v_refunds,'netSalesMinor',v_allocated-v_refunds,
    'cashPaymentsMinor',v_cash,'cashRefundsMinor',v_cash_refunds,
    'cashSalesNetMinor',v_cash-v_cash_refunds,
    'operatingExpensesMinor',v_expenses+v_bank_fees,
    'manualExpensesMinor',v_expenses,'staffPaymentsMinor',v_staff_expenses,
    'bankFeesMinor',v_bank_fees,
    'totalExpensesMinor',v_expenses+v_staff_expenses+v_bank_fees,
    'cogsMinor',case when v_missing>0 then null else v_cogs end,
    'estimatedOperatingProfitMinor',
       case when v_missing>0 then null
         else v_allocated-v_refunds-v_cogs-v_expenses-v_staff_expenses-v_bank_fees end,
    'wasteCostMinor',v_waste,'missingInventoryCostCount',v_missing,
    'unattributedPaymentCount',v_unmapped,
    'paymentBreakdown',v_breakdown,'cashierReconciliations',v_reconciliations,
    'missingCashierReconciliationCount',v_recon_missing,
    'postFinalizationAdjustmentsMinor',v_adjustments,
    'financialFinalized',exists(
      select 1 from public.end_day_financial_snapshots z
      where z.business_id=v_business_id and z.shop_id=p_shop_id
        and z.business_day_id=v_day.id)
  ) || private.plan7_shop_money_at_day_v1(v_business_id,p_shop_id,v_day.id);
end;
$$;

create or replace function public.admin_finance_report_query_v1(
  p_actor_employee_id uuid,
  p_shop_ids uuid[],
  p_area text,
  p_start_date date,
  p_end_date date,
  p_page_limit integer default 50,
  p_offset integer default 0,
  p_source text default null
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_shop_id uuid;
  v_authorized boolean;
  v_subject jsonb;
  v_rows jsonb;
  v_summary jsonb;
  v_area text:=p_area;
begin
  if p_shop_ids is null or cardinality(p_shop_ids)=0 or cardinality(p_shop_ids)>50
    or (select count(distinct x) from unnest(p_shop_ids) x)<>cardinality(p_shop_ids)
    or p_start_date is null or p_end_date is null
    or p_end_date<p_start_date or p_end_date-p_start_date>730
    or p_page_limit not between 1 and 100 or p_offset not between 0 and 20000
    or (p_source is not null and p_source not in ('POS','ONLINE'))
    or (p_source is not null and v_area not in ('sales','payments','products','customers','delivery','tax','refunds','shop-comparison','loyalty','promotions'))
    or v_area not in ('sales','profit','products','inventory-consumption',
      'waste','theoretical-variance','margin-variance','purchasing',
      'customers','payments','expenses','staff','delivery','refunds',
      'tax','end-day','bank-cash','shop-comparison') then
    return jsonb_build_object('ok',false,'code','report_filters_invalid');
  end if;

  foreach v_shop_id in array p_shop_ids loop
    select a.business_id,a.authorized into v_business_id,v_authorized
    from public.resolve_admin_authorization_v1(
      p_actor_employee_id,v_shop_id,'reports.view') a;
    if not coalesce(v_authorized,false) or v_business_id is null then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    if not exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop_id,
        private.plan7_report_required_permission_v1(v_area)) a where a.authorized
    ) then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
  end loop;

  with facts as (
    select p.id::text source_id,p.shop_id,p.recognized_at occurred_at,
      'payment'::text source_kind,p.payment_method_label_snapshot label,
      p.allocated_minor::numeric amount_minor,1::bigint quantity,
      o.source order_source,
      case when v_area='profit' and p.allocated_minor>0
        and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
        then private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
        else false end cost_missing
    from private.recognized_order_payments_v2 p
    join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where v_area in ('sales','profit','payments','shop-comparison')
      and p.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
    union all
    select r.id::text,r.shop_id,r.created_at,
      'refund',r.reason_label_snapshot,
      -r.amount_minor::numeric,-1::bigint,o.source,false
    from public.admin_order_refunds r
    join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
    where v_area in ('sales','profit','refunds','shop-comparison')
      and r.business_id=v_business_id and r.shop_id=any(p_shop_ids)
      and r.state='POSTED' and (p_source is null or o.source=p_source)
    union all
    select oi.id::text,oi.shop_id,o.created_at,'order-item',
      oi.product_name_snapshot,
      (oi.unit_price_minor::numeric*oi.quantity),oi.quantity::bigint,
      o.source,false
    from public.order_items oi
    join public.orders o on o.id=oi.order_id and o.shop_id=oi.shop_id
    where v_area='products' and oi.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
    union all
    select m.id::text,m.shop_id,m.created_at,'inventory-movement',
      coalesce(i.name,m.movement_type),
      case when m.unit_cost_minor is not null then
        round(case when v_area='profit'
          then m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
          else -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000 end)
        else null::numeric end,
      m.quantity_delta_micros::bigint,null::text,
      m.unit_cost_minor is null
    from public.inventory_movements m
    left join public.inventory_items i on i.id=m.inventory_item_id
      and i.shop_id=m.shop_id
    where m.shop_id=any(p_shop_ids)
      and ((v_area in ('inventory-consumption','profit')
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL'))
        or (v_area='waste' and m.movement_type='WASTE')
        or (v_area='theoretical-variance'
             and m.movement_type in ('STOCKTAKE_ADJUSTMENT','ADMIN_ADJUSTMENT'))
        or (v_area='margin-variance'
             and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL')))
    union all
    select po.id::text,po.shop_id,po.created_at,'purchase-order',
      coalesce(po.reference,po.status),null::numeric,1::bigint,null::text,true
    from public.purchase_orders po
    where v_area='purchasing' and po.business_id=v_business_id
      and po.shop_id=any(p_shop_ids)
    union all
    select o.id::text,o.shop_id,o.created_at,'customer-order',
      coalesce(o.customer_name_snapshot,'Customer order'),
      o.total_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='customers' and o.shop_id=any(p_shop_ids)
      and o.customer_contact_id is not null
      and (p_source is null or o.source=p_source)
    union all
    select o.id::text,o.shop_id,o.created_at,'delivery-order',
      coalesce(o.delivery_zone_label_snapshot,'Delivery'),
      o.final_delivery_fee_minor::numeric,1::bigint,o.source,false
    from public.orders o where v_area='delivery' and o.shop_id=any(p_shop_ids)
      and o.order_type_behavior_snapshot='DELIVERY'
      and (p_source is null or o.source=p_source)
    union all
    select o.id::text,o.shop_id,o.created_at,'tax-service',
      'Tax and service charge',
      (o.tax_minor+o.service_charge_minor)::numeric,1::bigint,o.source,false
    from public.orders o where v_area='tax' and o.shop_id=any(p_shop_ids)
      and (p_source is null or o.source=p_source)
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'bank-fee',
      'Bank/settlement provider fee',fm.amount_minor::numeric,
      1::bigint,null::text,false
    from public.finance_movements fm
    where v_area in ('expenses','profit') and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids) and fm.movement_type='BANK_FEE'
    union all
    select e.id::text,e.shop_id,e.created_at,'expense',
      e.description,(-e.amount_minor)::numeric,1::bigint,null::text,false
    from public.expenses e
    where v_area in ('expenses','profit') and e.shop_id=any(p_shop_ids)
      and e.kind='MANUAL' and e.deleted_at is null
    union all
    select sp.staff_payment_record_id::text,sp.shop_id,sp.created_at,
      'staff-payment','Staff payment',
      -sp.paid_amount_minor::numeric,1::bigint,null::text,false
    from public.staff_payment_expense_events sp
    where v_area in ('expenses','staff','profit')
      and sp.business_id=v_business_id and sp.shop_id=any(p_shop_ids)
    union all
    select fm.id::text,fm.shop_id,fm.created_at,'finance-movement',
      fm.movement_type,fm.amount_minor::numeric,1::bigint,null::text,false
    from public.finance_movements fm
    where v_area='bank-cash' and fm.business_id=v_business_id
      and fm.shop_id=any(p_shop_ids)
    union all
    select z.id::text,z.shop_id,z.finalized_at,'financial-z',
      'Finalized Z',nullif(z.snapshot->>'estimatedOperatingProfitMinor','')::numeric,
      1::bigint,null::text,
      (z.snapshot->>'estimatedOperatingProfitMinor') is null
    from public.end_day_financial_snapshots z
    where v_area='end-day' and z.business_id=v_business_id
      and z.shop_id=any(p_shop_ids)
  ),
  scoped as (
    select f.* from facts f
    where (f.occurred_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and f.occurred_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo'))
  ),
  aggregate as (
    select count(*) event_count,coalesce(sum(amount_minor),0) total_minor,
      count(*) filter(where cost_missing) incomplete_cost_events,
      coalesce(sum(quantity),0) total_quantity
    from scoped
  ),
  page as (
    select f.source_id,f.shop_id,f.occurred_at,f.source_kind,f.label,
      f.amount_minor,f.quantity,f.order_source,f.cost_missing
    from scoped f
    order by f.occurred_at desc,f.source_id desc
    limit p_page_limit offset p_offset
  )
  select
    jsonb_build_object(
      'eventCount',a.event_count,
      'orderCount',(
        select count(*) from public.orders o
        where o.shop_id=any(p_shop_ids)
          and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
          and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
          and (p_source is null or o.source=p_source)
      ),
      'totalAmountMinor',
        case when a.incomplete_cost_events>0
          and v_area in ('profit','inventory-consumption','waste','margin-variance')
          then null else a.total_minor end,
      'totalQuantity',a.total_quantity,'incompleteCostEvents',a.incomplete_cost_events,
      'coverageNote',
        case when v_area='profit' and a.incomplete_cost_events>0 then
          'Verified historical recipe and consumption coverage is incomplete; operating profit is unavailable'
        when v_area='profit' then
          'Calendar estimate: sales by order date; recorded consumption and refunds by event date; expenses by posted date in this legacy report. Use End Day for business-shift totals.'
        when v_area='margin-variance' then
          'Recorded inventory cost movements only; theoretical margin baseline unavailable'
        when v_area='theoretical-variance' then
          'Stocktake/adjustment movements, not inferred theoretical usage'
        when v_area='purchasing' then
          'Order count only; received cost requires authoritative receipt valuation'
        else null end),
    coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.source_id,'shopId',p.shop_id,'occurredAt',p.occurred_at,
      'sourceKind',p.source_kind,'label',p.label,
      'amountMinor',p.amount_minor,'quantity',p.quantity,
      'orderSource',p.order_source,'costMissing',p.cost_missing)
      order by p.occurred_at desc,p.source_id desc) from page p),'[]'::jsonb)
  into v_summary,v_rows from aggregate a;

  return jsonb_build_object('ok',true,'area',v_area,
    'fromDate',p_start_date,'toDate',p_end_date,
    'shopIds',p_shop_ids,'source',p_source,
    'summary',v_summary,'rows',v_rows,
    'nextOffset',case when jsonb_array_length(v_rows)=p_page_limit
      then p_offset+p_page_limit else null end);
end;
$$;

create or replace function public.admin_plan7_dashboard_metrics_v1(
  p_actor_employee_id uuid,p_shop_ids uuid[],p_start_date date,p_end_date date
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_shop uuid; v_business_id uuid; v_authorized boolean; v_role text;
  v_can_approve boolean:=true; v_profit jsonb;
  v_can_finance boolean:=true; v_can_inventory boolean:=true;
  v_can_staff boolean:=true; v_can_delivery boolean:=true;
  v_can_catalog boolean:=true;
  v_result jsonb;
begin
  if p_shop_ids is null or cardinality(p_shop_ids) not between 1 and 50
     or (select count(distinct id) from unnest(p_shop_ids) id)<>cardinality(p_shop_ids)
     or p_start_date is null or p_end_date is null or p_end_date<p_start_date
     or p_end_date-p_start_date>31 then
    return jsonb_build_object('ok',false,'code','dashboard_scope_invalid');
  end if;
  foreach v_shop in array p_shop_ids loop
    select a.business_id,a.authorized,a.employee_role
    into v_business_id,v_authorized,v_role
    from public.resolve_admin_authorization_v1(
      p_actor_employee_id,v_shop,'reports.view') a;
    if not coalesce(v_authorized,false) or v_business_id is null then
      return jsonb_build_object('ok',false,'code','permission_forbidden');
    end if;
    v_can_approve := v_can_approve and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'approvals.review') a where a.authorized);
    v_can_finance := v_can_finance and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'finance.view') a where a.authorized);
    v_can_inventory := v_can_inventory and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'inventory.view') a where a.authorized);
    v_can_staff := v_can_staff and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'staff.view') a where a.authorized);
    v_can_delivery := v_can_delivery and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'delivery.view') a where a.authorized);
    v_can_catalog := v_can_catalog and exists (
      select 1 from public.resolve_admin_authorization_v1(
        p_actor_employee_id,v_shop,'catalog.view') a where a.authorized);
  end loop;
  if v_can_finance then
    v_profit:=public.admin_finance_report_query_v2(
      p_actor_employee_id,p_shop_ids,'profit',
      p_start_date,p_end_date,1,0,null::text,'{}'::jsonb);
    if v_profit->>'ok'<>'true' then return v_profit; end if;
  else
    v_profit := '{}'::jsonb;
  end if;

  with scope_orders as (
    select o.id,o.shop_id,o.created_at,o.source,o.status,
      o.order_type_behavior_snapshot from public.orders o
    where o.shop_id=any(p_shop_ids)
      and o.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and o.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
  ),
  cash_events as (
    select o.shop_id,o.source,(p.recognized_at at time zone 'Africa/Cairo')::date event_date,
      p.allocated_minor::numeric amount_minor
    from private.recognized_order_payments_v2 p join public.orders o
      on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=any(p_shop_ids)
      and p.recognized_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and p.recognized_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
    union all
    select r.shop_id,o.source,(r.created_at at time zone 'Africa/Cairo')::date,
      -r.amount_minor::numeric
    from public.admin_order_refunds r join public.orders o
      on o.id=r.order_id and o.shop_id=r.shop_id
    where r.business_id=v_business_id and r.shop_id=any(p_shop_ids)
      and r.state='POSTED'
      and r.created_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and r.created_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
  ),
  stock_alerts as (
    select * from private.inventory_stock_alert_counts_v1(p_shop_ids) where v_can_inventory
  ),
  product_rank as (
    select oi.product_id,oi.product_name_snapshot label,
      coalesce(sum(oi.quantity),0)::bigint quantity,
      coalesce(sum(oi.quantity*oi.unit_price_minor),0)::bigint sales_minor
    from public.order_items oi join scope_orders o
      on o.id=oi.order_id and o.shop_id=oi.shop_id
    where o.status in ('DONE','ACTIVE')
      and exists (select 1 from private.recognized_order_payments_v2 p
        where p.shop_id=o.shop_id and p.order_id=o.id
          and p.allocated_minor>0)
      -- A partially paid order counts its item quantity once, never per payment.
    group by oi.product_id,oi.product_name_snapshot
    order by quantity desc,sales_minor desc,oi.product_id
    limit 5
  ),
  shop_totals as (
    select s.id,s.name,
      (select count(*) from scope_orders o where o.shop_id=s.id) order_count,
      (select coalesce(sum(e.amount_minor),0)::bigint
       from cash_events e where e.shop_id=s.id) net_sales_minor
    from public.shops s where s.id=any(p_shop_ids)
  )
  select jsonb_build_object(
    'ok',true,
    'periodStart',p_start_date,'periodEnd',p_end_date,
    'orderCount',(select count(*) from scope_orders),
    'netSalesMinor',(select coalesce(sum(e.amount_minor),0)::bigint from cash_events e),
    'averageOrderMinor',(select case when count(*)=0 then null else
      round((select coalesce(sum(e.amount_minor),0) from cash_events e)/count(*))::bigint end
      from (select distinct p.order_id
        from private.recognized_order_payments_v2 p
        join public.orders paid on paid.id=p.order_id and paid.shop_id=p.shop_id
        where paid.shop_id=any(p_shop_ids) and p.recognized_at >= (p_start_date::timestamp at time zone 'Africa/Cairo') and p.recognized_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')
      ) paid_orders),
    'estimatedOperatingProfitMinor',case when v_can_finance
      then v_profit->'summary'->'totalAmountMinor' else null end,
    'lowStockCount',(select low_stock_count from stock_alerts),
    'outOfStockCount',(select out_of_stock_count from stock_alerts),
    'failedOnlineOrderCount',(select count(*) from public.online_order_requests r
      where r.shop_id=any(p_shop_ids) and r.status='REJECTED'
      and r.resolved_at >= (p_start_date::timestamp at time zone 'Africa/Cairo')
      and r.resolved_at < ((p_end_date+1)::timestamp at time zone 'Africa/Cairo')),
    'pendingApprovalCount',case when v_can_approve then
      (select count(*) from public.admin_approval_requests ar
       where ar.business_id=v_business_id and ar.status='PENDING'
       and (ar.shop_id=any(p_shop_ids) or
         (ar.shop_id is null and v_role in ('OWNER','ADMIN')))
       and (ar.expires_at is null or ar.expires_at>now()))
      else null end,
    'deliveryOpenCount',case when v_can_delivery then (select count(*) from scope_orders o
      where o.order_type_behavior_snapshot='DELIVERY' and o.status='ACTIVE') else null end,
    'staffOnShiftCount',case when v_can_staff then (select count(distinct a.employee_id)
      from public.attendance_events a
      where a.business_id=v_business_id and a.shop_id=any(p_shop_ids)
        and a.event_type='SESSION_START'
        and not exists(select 1 from public.attendance_events ended
          where ended.business_id=a.business_id and ended.shop_id=a.shop_id
            and ended.worker_session_id=a.worker_session_id
            and ended.event_type='SESSION_END'
            and ended.occurred_at>=a.occurred_at)) else null end,
    'salesTrend',(select coalesce(jsonb_agg(jsonb_build_object(
        'date',d.day::date,'netSalesMinor',coalesce(t.net_minor,0))
        order by d.day),'[]'::jsonb)
      from generate_series(p_start_date,p_end_date,interval '1 day') d(day)
      left join (select event_date,sum(amount_minor)::bigint net_minor
        from cash_events group by event_date) t on t.event_date=d.day::date),
    'topProducts',case when v_can_catalog then (select coalesce(jsonb_agg(jsonb_build_object(
        'name',p.label,'quantity',p.quantity,'recordedSalesMinor',p.sales_minor)
        order by p.quantity desc,p.sales_minor desc),'[]'::jsonb) from product_rank p)
      else '[]'::jsonb end,
    'sourceMix',(select coalesce(jsonb_agg(jsonb_build_object(
        'source',a.source,'orderCount',a.orders)
        order by a.source),'[]'::jsonb) from (
        select o.source,count(*) orders from scope_orders o group by o.source) a),
    'shopComparison',(select coalesce(jsonb_agg(jsonb_build_object(
        'shopName',s.name,'orderCount',s.order_count,
        'netSalesMinor',s.net_sales_minor)
        order by s.name),'[]'::jsonb) from shop_totals s)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.admin_orders_kpis_v1(
  p_actor_employee_id uuid,
  p_shop_id uuid,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $function$
declare
  v_business_id uuid;
  v_authorized boolean := false;
  v_can_finance boolean := false;
  v_orders bigint := 0;
  v_active bigint := 0;
  v_paid_orders bigint := 0;
  v_net numeric := 0;
  v_average numeric;
begin
  if p_actor_employee_id is null or p_shop_id is null
    or (p_from is not null and p_to is not null
      and (p_to < p_from or p_to - p_from > interval '366 days')) then
    return jsonb_build_object('ok', false, 'code', 'orders_kpi_range_invalid');
  end if;

  select a.business_id, a.authorized into v_business_id, v_authorized
  from public.resolve_admin_authorization_v1(
    p_actor_employee_id, p_shop_id, 'orders.view'
  ) a;

  if not coalesce(v_authorized, false) or v_business_id is null then
    return jsonb_build_object('ok', false, 'code', 'permission_forbidden');
  end if;

  select exists(
    select 1 from public.resolve_admin_authorization_v1(
      p_actor_employee_id, p_shop_id, 'finance.view'
    ) a
    where a.authorized and a.business_id = v_business_id
  ) into v_can_finance;

  select count(*), count(*) filter (where o.status = 'ACTIVE')
  into v_orders, v_active
  from public.orders o
  where o.shop_id = p_shop_id
    and (p_from is null or o.created_at >= p_from)
    and (p_to is null or o.created_at <= p_to);

  if v_can_finance then
    select count(distinct p.order_id) into v_paid_orders
    from private.recognized_order_payments_v2 p
    join public.orders o on o.id = p.order_id and o.shop_id = p.shop_id
    where o.shop_id = p_shop_id and p.allocated_minor > 0
      and (p_from is null or p.recognized_at >= p_from)
      and (p_to is null or p.recognized_at <= p_to);

    select coalesce(sum(ev.amount_minor), 0)::numeric into v_net
    from (
      select p.allocated_minor::numeric amount_minor
      from private.recognized_order_payments_v2 p
      join public.orders o on o.id = p.order_id and o.shop_id = p.shop_id
      where o.shop_id = p_shop_id
        and (p_from is null or p.recognized_at >= p_from)
        and (p_to is null or p.recognized_at <= p_to)
      union all
      select -r.amount_minor::numeric
      from public.admin_order_refunds r
      join public.orders o on o.id = r.order_id and o.shop_id = r.shop_id
      where r.business_id = v_business_id and r.shop_id = p_shop_id
        and r.state = 'POSTED'
        and (p_from is null or r.created_at >= p_from)
        and (p_to is null or r.created_at <= p_to)
    ) ev;

    -- Do not round/serialize financial fields outside the JS safe integer range.
    if abs(v_net) > 9007199254740991 then
      return jsonb_build_object('ok',false,'code','orders_kpi_overflow');
    end if;
    v_average := case when v_paid_orders = 0 then null
      else round(v_net / v_paid_orders) end;
  end if;

  return jsonb_build_object(
    'ok', true,
    'shopId', p_shop_id,
    'orderCount', v_orders,
    'activeOrderCount', v_active,
    'netSalesMinor', case when v_can_finance then v_net::bigint else null end,
    'averageOrderMinor', case when v_can_finance then v_average::bigint else null end,
    'denominatorPaidOrderCount', case when v_can_finance then v_paid_orders else null end
  );
end;
$function$;

create or replace function private.plan7_drawer_facts_v1(
 p_business_id uuid,p_shop_id uuid,p_business_day_id uuid,p_worker_id uuid)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_day public.business_days%rowtype; v_sales bigint;v_refunds bigint;v_adjustments bigint;v_opening bigint;
begin
 select * into v_day from public.business_days d
 where d.id=p_business_day_id and d.shop_id=p_shop_id;
 if not found then return jsonb_build_object('ok',false); end if;
 select coalesce(sum(p.allocated_minor),0) into v_sales
 from private.recognized_order_payments_v2 p join public.orders o
 on o.id=p.order_id and o.shop_id=p.shop_id
 where o.shop_id=p_shop_id and o.business_day_id=p_business_day_id
 and o.operator_worker_id=p_worker_id and p.logic_type_snapshot='CASH';
 select coalesce(sum(r.amount_minor),0) into v_refunds
 from public.admin_order_refunds r
 join public.payments p on p.id=r.payment_id and p.shop_id=r.shop_id
 join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
 where r.business_id=p_business_id and r.state='POSTED'
 and r.shop_id=p_shop_id and o.business_day_id=p_business_day_id
 and o.operator_worker_id=p_worker_id and p.logic_type_snapshot='CASH';
 select coalesce(sum(fm.amount_minor),0),
 count(*) filter(where fm.movement_type='OPENING_FLOAT')
 into v_adjustments,v_opening
 from public.finance_movements fm
 join public.finance_accounts a on a.id=fm.finance_account_id and a.business_id=fm.business_id
 left join private.direct_purchase_payments purchase_payment
 on fm.source_kind='DIRECT_PURCHASE_PAYMENT' and fm.source_id=purchase_payment.id::text
 where fm.business_id=p_business_id and fm.shop_id=p_shop_id and
 fm.actor_worker_id=p_worker_id and a.account_type='CASH'
 and fm.movement_type not in ('SALE','REFUND')
 and ((fm.source_kind='DIRECT_PURCHASE_PAYMENT' and purchase_payment.business_day_id=p_business_day_id)
 or (fm.source_kind is distinct from 'DIRECT_PURCHASE_PAYMENT' and fm.created_at>=v_day.started_at
   and fm.created_at<coalesce(v_day.ended_at,now())));
 return jsonb_build_object('ok',true,
 'cashSalesExpectationMinor',v_sales-v_refunds,
 'recordedCashMovementMinor',v_adjustments,
 'openingFloatRecorded',v_opening>0,
 'recordedDrawerExpectationMinor',v_sales-v_refunds+v_adjustments);
end;$$;

create or replace function public.finance_cashier_expectations_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_business_day_id uuid
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;v_authorized boolean;v_rows jsonb;
begin
  select a.business_id,a.authorized into v_business_id,v_authorized
  from public.resolve_admin_authorization_v1(
    p_actor_employee_id,p_shop_id,'finance.view') a;
  if not coalesce(v_authorized,false) or v_business_id is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  if not exists(select 1 from public.business_days d
    where d.id=p_business_day_id and d.shop_id=p_shop_id) then
    return jsonb_build_object('ok',false,'code','finance_day_not_found');
  end if;
  with receipts as (
    select o.operator_worker_id worker_id,
      sum(p.allocated_minor)::bigint cash_in
    from private.recognized_order_payments_v2 p
    join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=p_shop_id and o.business_day_id=p_business_day_id
      and p.logic_type_snapshot='CASH'
    group by o.operator_worker_id
  ),
  refunded as (
    select o.operator_worker_id worker_id,sum(r.amount_minor)::bigint cash_out
    from public.admin_order_refunds r
    join public.payments p on p.id=r.payment_id and p.shop_id=r.shop_id
    join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where r.business_id=v_business_id and r.shop_id=p_shop_id
      and r.state='POSTED' and o.business_day_id=p_business_day_id
      and p.logic_type_snapshot='CASH'
    group by o.operator_worker_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'cashierWorkerId',w.id,'displayName',w.display_name,
    'cashCollectedMinor',coalesce(rc.cash_in,0),
    'postedCashRefundsMinor',coalesce(rf.cash_out,0),
    'expectedMinor',(d.facts->>'recordedDrawerExpectationMinor')::bigint,
    'cashSalesExpectationMinor',d.facts->'cashSalesExpectationMinor',
    'recordedCashMovementMinor',d.facts->'recordedCashMovementMinor',
    'openingFloatRecorded',d.facts->'openingFloatRecorded',
    'actualMinor',rec.actual_minor,
    'varianceMinor',rec.variance_minor,
    'reconciled',rec.id is not null
  ) order by w.display_name,w.id),'[]'::jsonb) into v_rows
  from public.workers w
  left join receipts rc on rc.worker_id=w.id
  left join refunded rf on rf.worker_id=w.id
  left join public.cashier_reconciliations rec
    on rec.shop_id=p_shop_id and rec.business_day_id=p_business_day_id
       and rec.cashier_worker_id=w.id
  cross join lateral (select private.plan7_drawer_facts_v1(v_business_id,p_shop_id,p_business_day_id,w.id) facts) d
  where w.shop_id=p_shop_id and
  (coalesce(rc.cash_in,0)<>0 or coalesce(rf.cash_out,0)<>0 or
   (d.facts->>'recordedCashMovementMinor')::bigint<>0 or rec.id is not null);
  return jsonb_build_object('ok',true,'cashiers',v_rows);
end;
$$;

-- Enforce the physical dispatch boundary across every order writer, including
-- legacy Admin cancellation routes (not merely the Operations event gateway).
create function private.guard_delivery_order_state_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
 if new.delivery_settlement_deferred is distinct from old.delivery_settlement_deferred then raise exception 'TUX_DELIVERY_SETTLEMENT_POLICY_IMMUTABLE';end if;
 if old.dispatched_at is not null and new.dispatched_at is distinct from old.dispatched_at then raise exception 'TUX_DELIVERY_DISPATCH_INVALID';end if;
 if old.dispatched_at is null and new.dispatched_at is not null and (old.status<>'ACTIVE' or new.status<>'ACTIVE' or new.order_type_behavior_snapshot<>'DELIVERY') then raise exception 'TUX_DELIVERY_DISPATCH_INVALID';end if;
 if old.status is distinct from new.status and old.dispatched_at is not null and new.status='CANCELLED' then raise exception 'TUX_DELIVERY_DISPATCH_INVALID';end if;
 if old.status is distinct from new.status and new.delivery_settlement_deferred and new.status='DONE' and new.dispatched_at is null then raise exception 'TUX_DELIVERY_DISPATCH_REQUIRED';end if;
 return new;
end $$;
revoke all on function private.guard_delivery_order_state_v2() from public,anon,authenticated,service_role;
create trigger guard_delivery_order_state_v2 before update of status,dispatched_at,delivery_settlement_deferred on public.orders
for each row execute function private.guard_delivery_order_state_v2();

-- Returned lifecycle and locked Delivery Failed expense must be committed together.
create function private.assert_deferred_delivery_failed_expense_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
 if new.delivery_settlement_deferred and new.status='RETURNED'
 and not exists(select 1 from public.expenses x where x.shop_id=new.shop_id and x.order_id=new.id and x.kind='DELIVERY_FAILED' and x.deleted_at is null) then
  raise exception 'TUX_DELIVERY_RETURN_INVALID';end if;
 return new;
end $$;
revoke all on function private.assert_deferred_delivery_failed_expense_v2() from public,anon,authenticated,service_role;
create constraint trigger deferred_delivery_failed_expense_v2 after update of status on public.orders deferrable initially deferred
for each row execute function private.assert_deferred_delivery_failed_expense_v2();
