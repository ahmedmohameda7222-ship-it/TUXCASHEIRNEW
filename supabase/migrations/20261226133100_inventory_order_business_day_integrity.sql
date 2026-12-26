-- Do not rewrite historic order-linked stock. A mismatched existing row needs a
-- deliberate reconciliation; no implicit attribution to another Business Day.
do $$
begin
  if exists(select 1 from public.inventory_reservations r left join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id where o.id is null or r.business_day_id is distinct from o.business_day_id)
    or exists(select 1 from public.inventory_movements m left join public.orders o on o.id=m.order_id and o.shop_id=m.shop_id where m.movement_type in ('ORDER_RESERVATION','ORDER_CONSUMPTION','ORDER_RESERVATION_RELEASE','ORDER_CONSUMPTION_REVERSAL','CANCEL_RESTOCK') and m.order_id is not null and (o.id is null or m.business_day_id is distinct from o.business_day_id)) then
    raise exception 'inventory_order_day_reconciliation_required';
  end if;
end $$;

create or replace function private.enforce_inventory_order_day_v1()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.order_id is not null and not exists(select 1 from public.orders o where o.id=new.order_id and o.shop_id=new.shop_id and o.business_day_id=new.business_day_id) then
    raise exception 'TUX_INVENTORY_ORDER_BUSINESS_DAY_MISMATCH' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_inventory_order_day_v1() from public,anon,authenticated;
create trigger inventory_reservations_order_day
before insert or update of shop_id,order_id,business_day_id on public.inventory_reservations
for each row execute function private.enforce_inventory_order_day_v1();
create trigger inventory_movements_order_day
before insert on public.inventory_movements
for each row when (new.order_id is not null and new.movement_type in ('ORDER_RESERVATION','ORDER_CONSUMPTION','ORDER_RESERVATION_RELEASE','ORDER_CONSUMPTION_REVERSAL','CANCEL_RESTOCK'))
execute function private.enforce_inventory_order_day_v1();

CREATE OR REPLACE FUNCTION public.reserve_inventory_for_order_v1(p_shop_id uuid, p_order_id uuid, p_business_day_id uuid, p_worker_id uuid, p_requirements jsonb, p_command_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private'
AS $function$
declare
  v_line jsonb;
  v_item_id uuid;
  v_quantity bigint;
  v_available bigint;
  v_existing integer;
begin
  if p_shop_id is null
     or p_order_id is null
     or p_worker_id is null
     or p_requirements is null
     or jsonb_typeof(p_requirements) <> 'array'
     or jsonb_array_length(p_requirements) = 0
     or p_command_id is null
     or btrim(p_command_id) = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_reservation_command');
  end if;

  if not exists (
    select 1 from public.workers w
    where w.id = p_worker_id and w.shop_id = p_shop_id and w.active
  ) then
    return jsonb_build_object('ok', false, 'code', 'worker_not_found');
  end if;
  if not exists (
    select 1 from public.orders o where o.id = p_order_id and o.shop_id = p_shop_id
  ) then
    return jsonb_build_object('ok', false, 'code', 'order_not_found');
  end if;
  if p_business_day_id is not null and not exists (
    select 1 from public.business_days d
    where d.id = p_business_day_id and d.shop_id = p_shop_id
  ) then
    return jsonb_build_object('ok', false, 'code', 'business_day_not_found');
  end if;
  -- The order owns its Business Day. Same-shop membership alone cannot establish
  -- the correct day, and a missing day must never manufacture unattributed stock.
  if not exists (select 1 from public.orders o where o.shop_id=p_shop_id and o.id=p_order_id and o.business_day_id=p_business_day_id) then
    return jsonb_build_object('ok',false,'code','reservation_business_day_mismatch');
  end if;
  begin
    select jsonb_agg(jsonb_build_object('inventoryItemId',(req.value->>'inventoryItemId')::uuid,
                                      'quantityMicros',(req.value->>'quantityMicros')::bigint))
      into p_requirements from jsonb_array_elements(p_requirements) req;
  exception when invalid_text_representation or numeric_value_out_of_range then
    return jsonb_build_object('ok',false,'code','invalid_reservation_line');
  end;
  if exists(select 1 from jsonb_array_elements(p_requirements) req where req.value->>'inventoryItemId' is null
      or req.value->>'quantityMicros' is null or (req.value->>'quantityMicros')::bigint<=0)
    or (select count(distinct req.value->>'inventoryItemId') from jsonb_array_elements(p_requirements) req)<>jsonb_array_length(p_requirements) then
    return jsonb_build_object('ok',false,'code','invalid_reservation_line');
  end if;

  -- Serialize all direct transitions for this order before replay checks.
  -- Distinct orders still serialize stock by the existing item locks.
  perform pg_advisory_xact_lock(
    hashtextextended(
      'tux-inventory-order:' || p_shop_id::text || ':' || p_order_id::text,
      0
    )
  );

  select count(*) into v_existing
  from public.inventory_reservations r
  where r.shop_id = p_shop_id
    and r.order_id = p_order_id
    and r.reserve_command_id = p_command_id;
  -- An ambiguous network retry must replay the IDENTICAL canonical order
  -- reservation intent, never merely the same number of recipe ingredients.
  -- The stored reservation line set is immutable after its original command;
  -- reservation.status may have advanced to CONSUMED/RELEASED legitimately.
  if v_existing > 0 then
    if v_existing <> jsonb_array_length(p_requirements)
       or exists (
         select 1 from public.inventory_reservations r
         where r.shop_id = p_shop_id and r.order_id = p_order_id
           and r.reserve_command_id = p_command_id
           and (
             r.business_day_id is distinct from p_business_day_id
             or r.created_by_worker_id is distinct from p_worker_id
             or not exists (
               select 1 from jsonb_array_elements(p_requirements) req
               where req.value ->> 'inventoryItemId' = r.inventory_item_id::text
                 and req.value ->> 'quantityMicros' = r.quantity_micros::text
             )
           )
       )
       or exists (
         select 1 from jsonb_array_elements(p_requirements) req
         where not exists (
           select 1 from public.inventory_reservations r
           where r.shop_id = p_shop_id and r.order_id = p_order_id
             and r.reserve_command_id = p_command_id
             and req.value ->> 'inventoryItemId' = r.inventory_item_id::text
             and req.value ->> 'quantityMicros' = r.quantity_micros::text
         )
       ) then
      return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
    end if;
    return jsonb_build_object('ok', true, 'idempotentReplay', true);
  end if;

  for v_line in
    select value
    from jsonb_array_elements(p_requirements)
    order by value ->> 'inventoryItemId'
  loop
    begin
      v_item_id := (v_line ->> 'inventoryItemId')::uuid;
      v_quantity := (v_line ->> 'quantityMicros')::bigint;
    exception when others then
      return jsonb_build_object('ok', false, 'code', 'invalid_reservation_line');
    end;
    if v_quantity is null or v_quantity <= 0 then
      return jsonb_build_object('ok', false, 'code', 'invalid_reservation_line');
    end if;

    perform private.assert_inventory_item_shop_v1(p_shop_id, v_item_id);
    perform pg_advisory_xact_lock(
      hashtextextended('tux-inventory:' || p_shop_id::text || ':' || v_item_id::text, 0)
    );

    if exists (
      select 1 from public.inventory_reservations r
      where r.shop_id = p_shop_id
        and r.order_id = p_order_id
        and r.inventory_item_id = v_item_id
    ) then
      return jsonb_build_object('ok', false, 'code', 'reservation_conflict');
    end if;

    select b.available_micros into v_available
    from private.inventory_balance_v1(p_shop_id, v_item_id) b;

    if v_available < v_quantity then
      return jsonb_build_object(
        'ok', false,
        'code', 'insufficient_stock',
        'inventoryItemId', v_item_id,
        'availableMicros', v_available
      );
    end if;
  end loop;

  for v_line in
    select value
    from jsonb_array_elements(p_requirements)
    order by value ->> 'inventoryItemId'
  loop
    v_item_id := (v_line ->> 'inventoryItemId')::uuid;
    v_quantity := (v_line ->> 'quantityMicros')::bigint;

    insert into public.inventory_reservations(
      shop_id,
      business_day_id,
      order_id,
      inventory_item_id,
      quantity_micros,
      status,
      reserve_command_id,
      last_command_id,
      created_by_worker_id
    ) values (
      p_shop_id,
      p_business_day_id,
      p_order_id,
      v_item_id,
      v_quantity,
      'ACTIVE',
      p_command_id,
      p_command_id,
      p_worker_id
    );

    insert into public.inventory_movements(
      id,
      shop_id,
      business_day_id,
      inventory_item_id,
      movement_type,
      quantity_delta_micros,
      reserved_delta_micros,
      worker_id,
      order_id,
      compensates_movement_id,
      idempotency_key,
      source_kind,
      command_id,
      created_at
    ) values (
      gen_random_uuid(),
      p_shop_id,
      p_business_day_id,
      v_item_id,
      'ORDER_RESERVATION',
      0,
      v_quantity,
      p_worker_id,
      p_order_id,
      null,
      'order-reservation:' || p_command_id || ':' || v_item_id::text,
      'OPERATIONS',
      p_command_id,
      now()
    );
  end loop;

  return jsonb_build_object('ok', true, 'idempotentReplay', false);
end;
$function$;

revoke all on function public.reserve_inventory_for_order_v1(
  uuid,uuid,uuid,uuid,jsonb,text
) from public,anon,authenticated;
grant execute on function public.reserve_inventory_for_order_v1(
  uuid,uuid,uuid,uuid,jsonb,text
) to service_role;

create or replace function public.consume_inventory_for_order_v1(
  p_shop_id uuid,
  p_order_id uuid,
  p_worker_id uuid,
  p_command_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_row public.inventory_reservations%rowtype;
  v_count integer := 0;
begin
  if p_shop_id is null or p_order_id is null or p_worker_id is null
     or p_command_id is null or btrim(p_command_id) = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_consumption_command');
  end if;
  if not exists (
    select 1 from public.workers w
    where w.id = p_worker_id and w.shop_id = p_shop_id and w.active
  ) then
    return jsonb_build_object('ok', false, 'code', 'worker_not_found');
  end if;

  -- Serialize the order before inspecting the immutable ledger. A retry
  -- can arrive while the original is committing, or after a later transition.
  perform pg_advisory_xact_lock(
    hashtextextended('tux-inventory-order:' || p_shop_id::text || ':' || p_order_id::text,0)
  );
  if exists (
    select 1 from public.inventory_movements m
    where m.shop_id=p_shop_id and m.order_id=p_order_id
      and m.movement_type='ORDER_CONSUMPTION' and m.command_id=p_command_id
  ) then
    if exists (
      select 1 from public.inventory_movements m
      where m.shop_id=p_shop_id and m.order_id=p_order_id
        and m.movement_type='ORDER_CONSUMPTION' and m.command_id=p_command_id
        and m.worker_id is distinct from p_worker_id
    ) then
      return jsonb_build_object('ok',false,'code','idempotency_conflict');
    end if;
    return jsonb_build_object('ok',true,'idempotentReplay',true);
  end if;

  for v_row in
    select r.*
    from public.inventory_reservations r
    where r.shop_id = p_shop_id
      and r.order_id = p_order_id
      and r.status = 'ACTIVE'
    order by r.inventory_item_id
    for update
  loop
    perform pg_advisory_xact_lock(
      hashtextextended(
        'tux-inventory:' || p_shop_id::text || ':' || v_row.inventory_item_id::text,
        0
      )
    );

    insert into public.inventory_movements(
      id, shop_id, business_day_id, inventory_item_id, movement_type,
      quantity_delta_micros, reserved_delta_micros, worker_id, order_id,
      compensates_movement_id, idempotency_key, source_kind, command_id, created_at
    ) values (
      gen_random_uuid(), p_shop_id, v_row.business_day_id, v_row.inventory_item_id,
      'ORDER_CONSUMPTION', -v_row.quantity_micros, -v_row.quantity_micros,
      p_worker_id, p_order_id, null,
      'order-consumption:' || p_command_id || ':' || v_row.inventory_item_id::text,
      'OPERATIONS', p_command_id, now()
    );

    update public.inventory_reservations
    set status = 'CONSUMED', last_command_id = p_command_id, updated_at = now()
    where id = v_row.id;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    return jsonb_build_object('ok', false, 'code', 'reservation_not_active');
  end if;
  return jsonb_build_object('ok', true, 'idempotentReplay', false);
end;
$$;

create or replace function public.restore_order_reservation_v1(
  p_shop_id uuid,
  p_order_id uuid,
  p_worker_id uuid,
  p_command_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_row public.inventory_reservations%rowtype;
  v_count integer := 0;
begin
  if p_shop_id is null or p_order_id is null or p_worker_id is null
     or p_command_id is null or btrim(p_command_id) = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_restore_command');
  end if;
  if not exists (
    select 1 from public.workers w
    where w.id = p_worker_id and w.shop_id = p_shop_id and w.active
  ) then
    return jsonb_build_object('ok', false, 'code', 'worker_not_found');
  end if;

  -- Serialize the order before inspecting the immutable ledger. A retry
  -- can arrive while the original is committing, or after a later transition.
  perform pg_advisory_xact_lock(
    hashtextextended('tux-inventory-order:' || p_shop_id::text || ':' || p_order_id::text,0)
  );
  if exists (
    select 1 from public.inventory_movements m
    where m.shop_id=p_shop_id and m.order_id=p_order_id
      and m.movement_type='ORDER_CONSUMPTION_REVERSAL' and m.command_id=p_command_id
  ) then
    if exists (
      select 1 from public.inventory_movements m
      where m.shop_id=p_shop_id and m.order_id=p_order_id
        and m.movement_type='ORDER_CONSUMPTION_REVERSAL' and m.command_id=p_command_id
        and m.worker_id is distinct from p_worker_id
    ) then
      return jsonb_build_object('ok',false,'code','idempotency_conflict');
    end if;
    return jsonb_build_object('ok',true,'idempotentReplay',true);
  end if;

  for v_row in
    select r.*
    from public.inventory_reservations r
    where r.shop_id = p_shop_id
      and r.order_id = p_order_id
      and r.status = 'CONSUMED'
    order by r.inventory_item_id
    for update
  loop
    perform pg_advisory_xact_lock(
      hashtextextended(
        'tux-inventory:' || p_shop_id::text || ':' || v_row.inventory_item_id::text,
        0
      )
    );

    insert into public.inventory_movements(
      id, shop_id, business_day_id, inventory_item_id, movement_type,
      quantity_delta_micros, reserved_delta_micros, worker_id, order_id,
      compensates_movement_id, idempotency_key, source_kind, command_id, created_at
    ) values (
      gen_random_uuid(), p_shop_id, v_row.business_day_id, v_row.inventory_item_id,
      'ORDER_CONSUMPTION_REVERSAL', v_row.quantity_micros, v_row.quantity_micros,
      p_worker_id, p_order_id, null,
      'order-consumption-reversal:' || p_command_id || ':' || v_row.inventory_item_id::text,
      'OPERATIONS', p_command_id, now()
    );

    update public.inventory_reservations
    set status = 'ACTIVE', last_command_id = p_command_id, updated_at = now()
    where id = v_row.id;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    return jsonb_build_object('ok', false, 'code', 'reservation_not_consumed');
  end if;
  return jsonb_build_object('ok', true, 'idempotentReplay', false);
end;
$$;

create or replace function public.release_inventory_for_order_v1(
  p_shop_id uuid,
  p_order_id uuid,
  p_worker_id uuid,
  p_command_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_row public.inventory_reservations%rowtype;
  v_count integer := 0;
begin
  if p_shop_id is null or p_order_id is null or p_worker_id is null
     or p_command_id is null or btrim(p_command_id) = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_release_command');
  end if;
  if not exists (
    select 1 from public.workers w
    where w.id = p_worker_id and w.shop_id = p_shop_id and w.active
  ) then
    return jsonb_build_object('ok', false, 'code', 'worker_not_found');
  end if;

  -- Serialize the order before inspecting the immutable ledger. A retry
  -- can arrive while the original is committing, or after a later transition.
  perform pg_advisory_xact_lock(
    hashtextextended('tux-inventory-order:' || p_shop_id::text || ':' || p_order_id::text,0)
  );
  if exists (
    select 1 from public.inventory_movements m
    where m.shop_id=p_shop_id and m.order_id=p_order_id
      and m.movement_type='ORDER_RESERVATION_RELEASE' and m.command_id=p_command_id
  ) then
    if exists (
      select 1 from public.inventory_movements m
      where m.shop_id=p_shop_id and m.order_id=p_order_id
        and m.movement_type='ORDER_RESERVATION_RELEASE' and m.command_id=p_command_id
        and m.worker_id is distinct from p_worker_id
    ) then
      return jsonb_build_object('ok',false,'code','idempotency_conflict');
    end if;
    return jsonb_build_object('ok',true,'idempotentReplay',true);
  end if;

  for v_row in
    select r.*
    from public.inventory_reservations r
    where r.shop_id = p_shop_id
      and r.order_id = p_order_id
      and r.status = 'ACTIVE'
    order by r.inventory_item_id
    for update
  loop
    perform pg_advisory_xact_lock(
      hashtextextended(
        'tux-inventory:' || p_shop_id::text || ':' || v_row.inventory_item_id::text,
        0
      )
    );

    insert into public.inventory_movements(
      id, shop_id, business_day_id, inventory_item_id, movement_type,
      quantity_delta_micros, reserved_delta_micros, worker_id, order_id,
      compensates_movement_id, idempotency_key, source_kind, command_id, created_at
    ) values (
      gen_random_uuid(), p_shop_id, v_row.business_day_id, v_row.inventory_item_id,
      'ORDER_RESERVATION_RELEASE', 0, -v_row.quantity_micros,
      p_worker_id, p_order_id, null,
      'order-reservation-release:' || p_command_id || ':' || v_row.inventory_item_id::text,
      'OPERATIONS', p_command_id, now()
    );

    update public.inventory_reservations
    set status = 'RELEASED', last_command_id = p_command_id, updated_at = now()
    where id = v_row.id;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    return jsonb_build_object('ok', false, 'code', 'reservation_not_active');
  end if;
  return jsonb_build_object('ok', true, 'idempotentReplay', false);
end;
$$;
