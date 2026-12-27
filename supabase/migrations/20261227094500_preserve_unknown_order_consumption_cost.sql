-- A stock quantity without a canonical purchase cost is not free food. Preserve
-- the distinction between absent cost and an explicitly recorded zero. Existing
-- historic zeros are immutable and cannot be reclassified without provenance.
create or replace function private.bind_order_consumption_cost_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $order_consumption_cost$
declare
  v_unit_cost numeric(20, 6);
begin
  if new.movement_type not in ('ORDER_CONSUMPTION', 'ORDER_CONSUMPTION_REVERSAL', 'WASTE') then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.movement_type = new.movement_type
     and old.inventory_item_id = new.inventory_item_id then
    new.unit_cost_minor := old.unit_cost_minor;
    return new;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      'tux-inventory:' || new.shop_id::text || ':' || new.inventory_item_id::text,
      0
    )
  );

  if new.movement_type = 'ORDER_CONSUMPTION_REVERSAL' then
    -- Receivers may have reconciled the original cost after the local client
    -- recorded its copy. A linked reversal must use that immutable server cost,
    -- not the client's outdated value or today's weighted cost.
    if new.compensates_movement_id is null then
      new.unit_cost_minor := null;
      return new;
    end if;
    select m.unit_cost_minor into v_unit_cost
    from public.inventory_movements m
    where m.id = new.compensates_movement_id
      and m.shop_id = new.shop_id
      and m.inventory_item_id = new.inventory_item_id
      and m.order_id = new.order_id
      and m.movement_type = 'ORDER_CONSUMPTION';
    if not found then
      raise exception 'TUX_INVENTORY_UNDO_REVERSAL_MISMATCH';
    end if;
  else
    select c.weighted_unit_cost_minor into v_unit_cost
    from public.inventory_cost_state c
    where c.shop_id = new.shop_id
      and c.inventory_item_id = new.inventory_item_id;
  end if;

  new.unit_cost_minor := v_unit_cost;
  return new;
end;
$order_consumption_cost$;

revoke all on function private.bind_order_consumption_cost_v1()
  from public, anon, authenticated;
