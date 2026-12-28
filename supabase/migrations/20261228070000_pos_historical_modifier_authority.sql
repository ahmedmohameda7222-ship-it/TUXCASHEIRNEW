-- Preserve historical valid offline POS placements using their immutable
-- catalog revision while rejecting links whose historical active/quantity
-- authority was violated. Existing event receipts and accepted orders are
-- not updated. ONLINE placement retains its separately validated semantics.
begin;

create or replace function private.assert_operations_placement_inventory_requirements_v1(
  p_shop_id uuid,
  p_envelope jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $placement_requirements$
declare
  v_configuration_version integer;
  v_bundle jsonb;
  v_mismatch boolean;
begin
  begin
    v_configuration_version := (p_envelope #>> '{payload,configurationVersion}')::integer;
  exception when others then
    raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';
  end;

  if v_configuration_version is null
     or jsonb_typeof(p_envelope #> '{payload,order,items}') is distinct from 'array'
     or jsonb_typeof(p_envelope #> '{payload,inventoryMovements}') is distinct from 'array' then
    raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';
  end if;

  select s.bundle_json
    into v_bundle
  from public.operations_configuration_snapshots s
  where s.shop_id = p_shop_id
    and s.version = v_configuration_version;

  if not found
     or jsonb_typeof(v_bundle #> '{snapshot,products}') is distinct from 'array'
     or jsonb_typeof(v_bundle #> '{snapshot,modifiers}') is distinct from 'array'
     or jsonb_typeof(v_bundle #> '{snapshot,productModifierLinks}') is distinct from 'array'
     or jsonb_typeof(v_bundle #> '{snapshot,comboBeverageOptions}') is distinct from 'array'
     or jsonb_typeof(v_bundle #> '{snapshot,recipeLines}') is distinct from 'array' then
    raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';
  end if;

  begin
    if exists (
      select 1
      from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
      where not exists (
        select 1
        from jsonb_array_elements(v_bundle #> '{snapshot,products}') product
        where product.value ->> 'id' = item.value ->> 'productId'
      )
    ) or exists (
      select 1
      from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
      join lateral jsonb_array_elements(v_bundle #> '{snapshot,products}') product
        on product.value ->> 'id' = item.value ->> 'productId'
      where product.value ->> 'isCombo' = 'true'
        and jsonb_array_length(coalesce(item.value -> 'comboBeverages', '[]'::jsonb))
          <> (item.value ->> 'quantity')::integer
    ) or exists (
      select 1
      from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
      cross join lateral jsonb_array_elements(
        coalesce(item.value -> 'modifiers', '[]'::jsonb)
      ) modifier
      where not exists (
        select 1
        from jsonb_array_elements(v_bundle #> '{snapshot,modifiers}') modifier_definition
        join lateral jsonb_array_elements(v_bundle #> '{snapshot,productModifierLinks}') link
          on link.value ->> 'modifierId' = modifier_definition.value ->> 'id'
        where modifier_definition.value ->> 'id' = modifier.value ->> 'modifierId'
          and link.value ->> 'productId' = item.value ->> 'productId'
          -- POS events use their immutable, declared catalog revision (including
          -- offline placements), not the latest published modifier state.
          -- A forbidden selection must not become valid merely by retrying with
          -- a newer version; trusted ONLINE snapshots retain existing semantics.
          and (
            p_envelope #>> '{payload,order,source}' is distinct from 'POS'
            or (
              modifier_definition.value -> 'active' = 'true'::jsonb
              and jsonb_typeof(modifier.value -> 'quantity') = 'number'
              and (modifier.value ->> 'quantity') ~ '^[1-9][0-9]*$'
              and (
                -- The original SQL publisher materialized an omitted optional
                -- maximum as NULL. Preserve that unlimited legacy representation.
                link.value -> 'maxQuantity' is null
                or link.value -> 'maxQuantity' = 'null'::jsonb
                or (
                  jsonb_typeof(link.value -> 'maxQuantity') = 'number'
                  and (link.value ->> 'maxQuantity') ~ '^[1-9][0-9]*$'
                  and (modifier.value ->> 'quantity')::numeric
                        <= (link.value ->> 'maxQuantity')::numeric
                )
              )
            )
          )
      )
    ) or (
      p_envelope #>> '{payload,order,source}' = 'POS'
      and exists (
        select 1
        from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
        where exists (
          select 1
          from jsonb_array_elements(coalesce(item.value -> 'modifiers','[]'::jsonb)) modifier
          group by modifier.value ->> 'modifierId'
          having count(*) > 1
        )
      )
    ) or exists (
      select 1
      from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
      cross join lateral jsonb_array_elements(
        coalesce(item.value -> 'comboBeverages', '[]'::jsonb)
      ) beverage
      where not exists (
        select 1
        from jsonb_array_elements(v_bundle #> '{snapshot,comboBeverageOptions}') option_definition
        join lateral jsonb_array_elements(v_bundle #> '{snapshot,products}') beverage_product
          on beverage_product.value ->> 'id' = option_definition.value ->> 'beverageProductId'
        where option_definition.value ->> 'comboProductId' = item.value ->> 'productId'
          and option_definition.value ->> 'beverageProductId' = beverage.value ->> 'productId'
      )
    ) then
      raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';
    end if;
  exception
    when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';
  end;

  with order_items as (
    select item.value as item
    from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
  ),
  product_uses as (
    select
      (item ->> 'productId')::uuid as product_id,
      (item ->> 'quantity')::numeric as multiplier
    from order_items

    union all

    select
      (beverage.value ->> 'productId')::uuid,
      1::numeric
    from order_items
    cross join lateral jsonb_array_elements(
      coalesce(item -> 'comboBeverages', '[]'::jsonb)
    ) beverage

    union all

    select
      (modifier_definition.value ->> 'standaloneProductId')::uuid,
      ((modifier.value ->> 'quantity')::numeric * (item ->> 'quantity')::numeric)
    from order_items
    cross join lateral jsonb_array_elements(
      coalesce(item -> 'modifiers', '[]'::jsonb)
    ) modifier
    join lateral jsonb_array_elements(v_bundle #> '{snapshot,modifiers}') modifier_definition
      on modifier_definition.value ->> 'id' = modifier.value ->> 'modifierId'
    where modifier_definition.value ->> 'standaloneProductId' is not null
  ),
  expected as (
    select
      (recipe.value ->> 'inventoryItemId')::uuid as inventory_item_id,
      sum((recipe.value ->> 'quantityMicros')::numeric * product_uses.multiplier) as quantity_micros
    from product_uses
    join lateral jsonb_array_elements(v_bundle #> '{snapshot,recipeLines}') recipe
      on recipe.value ->> 'productId' = product_uses.product_id::text
    group by (recipe.value ->> 'inventoryItemId')::uuid
  ),
  submitted as (
    select
      (movement.value ->> 'itemId')::uuid as inventory_item_id,
      sum(
        case movement.value ->> 'movementType'
          when 'ORDER_RESERVATION'
            then (movement.value ->> 'reservedDeltaMicros')::numeric
          when 'ORDER_CONSUMPTION'
            then -((movement.value ->> 'quantityDeltaMicros')::numeric)
          else null
        end
      ) as quantity_micros,
      bool_and(
        (
          movement.value ->> 'movementType' = 'ORDER_RESERVATION'
          and (movement.value ->> 'quantityDeltaMicros')::numeric = 0
          and (movement.value ->> 'reservedDeltaMicros')::numeric > 0
        )
        or (
          movement.value ->> 'movementType' = 'ORDER_CONSUMPTION'
          and (movement.value ->> 'quantityDeltaMicros')::numeric < 0
          and coalesce((movement.value ->> 'reservedDeltaMicros')::numeric, 0) = 0
        )
      ) as lifecycle_shape_valid,
      count(*) as movement_count
    from jsonb_array_elements(p_envelope #> '{payload,inventoryMovements}') movement
    group by (movement.value ->> 'itemId')::uuid
  )
  select exists (
    select 1
    from expected e
    full join submitted s using (inventory_item_id)
    where e.inventory_item_id is null
       or s.inventory_item_id is null
       or s.lifecycle_shape_valid is distinct from true
       or s.movement_count <> 1
       or e.quantity_micros is distinct from s.quantity_micros
  )
  into v_mismatch;

  if coalesce(v_mismatch, false) then
    raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';
  end if;
end;
$placement_requirements$;

revoke all on function private.assert_operations_placement_inventory_requirements_v1(uuid, jsonb)
  from public, anon, authenticated;

commit;
