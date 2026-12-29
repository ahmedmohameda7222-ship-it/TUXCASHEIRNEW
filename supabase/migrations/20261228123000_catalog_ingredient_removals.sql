-- Explicit owner-defined removable ingredients; no existing data or history rewritten.
begin;
alter table public.products add column removable_ingredients jsonb not null default '[]'::jsonb check(jsonb_typeof(removable_ingredients)='array');

create function private.assert_product_ingredient_removals_v1(p_product jsonb,p_recipe_lines jsonb) returns void language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare defs jsonb:=coalesce(p_product->'removableIngredients','[]'::jsonb); row_value jsonb; recipe_count int; mapped int; ids text[]:='{}'; labels text[]:='{}'; mappings text[]:='{}';
begin
 if jsonb_typeof(defs) is distinct from 'array' or jsonb_array_length(defs)>12 then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
 if jsonb_array_length(defs)=0 then return;end if;
 if jsonb_typeof(p_recipe_lines) is distinct from 'array' then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
 select count(*) into recipe_count from jsonb_array_elements(p_recipe_lines) r where r->>'productId'=p_product->>'id';
 for row_value in select * from jsonb_array_elements(defs) loop
  if jsonb_typeof(row_value) is distinct from 'object' or (select count(*) from jsonb_object_keys(row_value))<>3
   or jsonb_typeof(row_value->'id') is distinct from 'string' or (row_value->>'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   or jsonb_typeof(row_value->'label') is distinct from 'string' or length(row_value->>'label') not between 1 and 80 or btrim(row_value->>'label')<>row_value->>'label' or row_value->>'label' ~ '[[:cntrl:]]'
   or not(row_value ? 'inventoryItemId') or jsonb_typeof(row_value->'inventoryItemId') not in ('null','string')
   or (row_value->>'id')=any(ids) or lower(row_value->>'label')=any(labels)
  then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
  ids:=array_append(ids,row_value->>'id');labels:=array_append(labels,lower(row_value->>'label'));
  if recipe_count=0 then
   if row_value->'inventoryItemId' is distinct from 'null'::jsonb then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
  else
   if jsonb_typeof(row_value->'inventoryItemId') is distinct from 'string' or (row_value->>'inventoryItemId')=any(mappings) then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
   select count(*) into mapped from jsonb_array_elements(p_recipe_lines) r where r->>'productId'=p_product->>'id' and r->>'inventoryItemId'=row_value->>'inventoryItemId';
   if mapped<>1 then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
   mappings:=array_append(mappings,row_value->>'inventoryItemId');
  end if;
 end loop;
end $$;
revoke all on function private.assert_product_ingredient_removals_v1(jsonb,jsonb) from public,anon,authenticated,service_role;
create function private.assert_catalog_ingredient_removals_v1(p_bundle jsonb) returns void language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare p jsonb;begin
 if jsonb_typeof(p_bundle#>'{snapshot,products}') is distinct from 'array' then return;end if;
 for p in select * from jsonb_array_elements(p_bundle#>'{snapshot,products}') loop
  if p ? 'removableIngredients' then perform private.assert_product_ingredient_removals_v1(p,p_bundle#>'{snapshot,recipeLines}');end if;
 end loop;
end $$;
revoke all on function private.assert_catalog_ingredient_removals_v1(jsonb) from public,anon,authenticated,service_role;

-- All publication paths use one immutable snapshot stream; materialize the
-- explicit optional definitions atomically, never derive them from descriptions.
create function private.materialize_snapshot_ingredient_removals_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 perform private.assert_catalog_ingredient_removals_v1(new.bundle_json);
 if jsonb_typeof(new.bundle_json#>'{snapshot,products}')='array' then
  update public.products p set removable_ingredients=coalesce(x.value->'removableIngredients','[]'::jsonb)
  from jsonb_array_elements(new.bundle_json#>'{snapshot,products}') x
  where p.shop_id=new.shop_id and p.id::text=x.value->>'id' and p.removable_ingredients is distinct from coalesce(x.value->'removableIngredients','[]'::jsonb);
 end if;
 return new;
end $$;
revoke all on function private.materialize_snapshot_ingredient_removals_v1() from public,anon,authenticated,service_role;
create trigger tux_catalog_snapshot_ingredient_removals after insert on public.operations_configuration_snapshots for each row execute function private.materialize_snapshot_ingredient_removals_v1();

create function private.assert_order_line_ingredient_removals_v1(p_bundle jsonb,p_items jsonb) returns void language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare line_value jsonb; p jsonb; selection jsonb; defs jsonb;begin
 for line_value in select * from jsonb_array_elements(p_items) loop
  selection:=coalesce(line_value->'removedIngredients','[]'::jsonb);
  if jsonb_typeof(selection) is distinct from 'array' or jsonb_array_length(selection)>12 then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
  if jsonb_array_length(selection)=0 then continue;end if;
  select x.value into p from jsonb_array_elements(p_bundle#>'{snapshot,products}') x where x.value->>'id'=line_value->>'productId';
  if p is null then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
  defs:=coalesce(p->'removableIngredients','[]'::jsonb);
  perform private.assert_product_ingredient_removals_v1(p,p_bundle#>'{snapshot,recipeLines}');
  -- Exact object equality and unique option ids; all names, quantities and mapped IDs remain trusted.
  if exists(select 1 from jsonb_array_elements(selection) r where not exists(select 1 from jsonb_array_elements(defs) d where d.value=r.value)) or (select count(distinct r.value->>'id') from jsonb_array_elements(selection) r)<>jsonb_array_length(selection) then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
 end loop;
end $$;
revoke all on function private.assert_order_line_ingredient_removals_v1(jsonb,jsonb) from public,anon,authenticated,service_role;

create function private.assert_online_ingredient_removal_binding_v1(p_shop uuid,p_order jsonb) returns void language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare original jsonb; placed jsonb:=p_order->'items';begin
 select r.trusted_items into original from public.online_order_requests r where r.shop_id=p_shop and r.id::text=p_order->>'idempotencyKey';
 if not exists(select 1 from jsonb_array_elements(coalesce(original,'[]'::jsonb)) x where coalesce(x.value->'removedIngredients','[]'::jsonb)<>'[]'::jsonb) and not exists(select 1 from jsonb_array_elements(placed) x where coalesce(x.value->'removedIngredients','[]'::jsonb)<>'[]'::jsonb) then return;end if;
 if original is null or jsonb_array_length(original)<>jsonb_array_length(placed) or exists(
 select 1 from jsonb_array_elements(original) with ordinality o(value,ord) full join jsonb_array_elements(placed) with ordinality p(value,ord) using(ord)
 where o.value->'productId' is distinct from p.value->'productId' or o.value->'quantity' is distinct from p.value->'quantity' or coalesce(o.value->'removedIngredients','[]'::jsonb) is distinct from coalesce(p.value->'removedIngredients','[]'::jsonb)) then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
end $$;
revoke all on function private.assert_online_ingredient_removal_binding_v1(uuid,jsonb) from public,anon,authenticated,service_role;

-- Defense in depth: no forged or stale nonempty selection can be inserted,
-- including from an Edge instance racing the latest catalog publication.
create function private.guard_online_ingredient_removals_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare bundle jsonb;begin
 if exists(select 1 from jsonb_array_elements(new.trusted_items) x where coalesce(x.value->'removedIngredients','[]'::jsonb)<>'[]'::jsonb) then
  -- Same ordering as saved-delivery intake: Auth ownership (if any), then
  -- the canonical catalog publication lock, before inserting/numbering the order.
  -- Re-read the authoritative snapshot only after the publisher commits/rolls back.
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||new.shop_id::text,0));
  select s.bundle_json into bundle from public.operations_configuration_snapshots s where s.shop_id=new.shop_id order by s.version desc limit 1;
  if not found then raise exception 'TUX_INVALID_REMOVABLE_INGREDIENT';end if;
  perform private.assert_order_line_ingredient_removals_v1(bundle,new.trusted_items);
 end if;
 return new;
end $$;
revoke all on function private.guard_online_ingredient_removals_v1() from public,anon,authenticated,service_role;
create trigger tux_online_ingredient_removals before insert on public.online_order_requests for each row execute function private.guard_online_ingredient_removals_v1();

create or replace function private.build_admin_catalog_core_bundle_v1(
  p_shop_id uuid,
  p_version integer,
  p_updated_at timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'snapshot', jsonb_build_object(
      'shopId', p_shop_id,
      'version', p_version,
      'updatedAt', p_updated_at,
      'categories', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', c.id,
          'shopId', c.shop_id,
          'slug', c.slug,
          'name', c.name,
          'description', c.description,
          'sortOrder', c.sort_order,
          'active', c.active
        ) order by c.sort_order, c.id)
        from public.menu_categories c
        where c.shop_id = p_shop_id
      ), '[]'::jsonb),
      'products', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id,
          'shopId', p.shop_id,
          'categoryId', p.category_id,
          'slug', p.slug,
          'name', p.name,
          'description', p.description,
          'priceMinor', p.price_minor,
          'imageKey', p.image_key,
          'family', p.family,
          'bestSeller', p.best_seller,
          'active', p.active,
          'soldOut', p.sold_out,
          'isCombo', p.is_combo,
          'sortOrder', p.sort_order
        ) || case when p.removable_ingredients='[]'::jsonb then '{}'::jsonb else jsonb_build_object('removableIngredients',p.removable_ingredients) end order by p.category_id, p.sort_order, p.id)
        from public.products p
        where p.shop_id = p_shop_id
      ), '[]'::jsonb),
      'modifiers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.id,
          'shopId', m.shop_id,
          'name', m.name,
          'priceMinor', m.price_minor,
          'standaloneProductId', m.standalone_product_id,
          'active', m.active,
          'sortOrder', m.sort_order
        ) order by m.sort_order, m.id)
        from public.modifiers m
        where m.shop_id = p_shop_id
      ), '[]'::jsonb),
      'productModifierLinks', coalesce((
        select jsonb_agg(jsonb_build_object(
          'shopId', pm.shop_id,
          'productId', pm.product_id,
          'modifierId', pm.modifier_id,
          'maxQuantity', pm.max_quantity,
          'sortOrder', pm.sort_order
        ) order by pm.product_id, pm.sort_order, pm.modifier_id)
        from public.product_modifiers pm
        where pm.shop_id = p_shop_id
      ), '[]'::jsonb),
      'comboBeverageOptions', coalesce((
        select jsonb_agg(jsonb_build_object(
          'shopId', cbo.shop_id,
          'comboProductId', cbo.combo_product_id,
          'beverageProductId', cbo.beverage_product_id,
          'sortOrder', cbo.sort_order
        ) order by cbo.combo_product_id, cbo.sort_order, cbo.beverage_product_id)
        from public.combo_beverage_options cbo
        where cbo.shop_id = p_shop_id
      ), '[]'::jsonb),
      'recipeLines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'shopId', rl.shop_id,
          'productId', rl.product_id,
          'inventoryItemId', rl.inventory_item_id,
          'quantityMicros', rl.quantity_micros
        ) order by rl.product_id, rl.inventory_item_id)
        from public.recipe_lines rl
        where rl.shop_id = p_shop_id
      ), '[]'::jsonb),
      'orderTypes', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', ot.id,
          'shopId', ot.shop_id,
          'name', ot.name,
          'behavior', ot.behavior,
          'active', ot.active,
          'sortOrder', ot.sort_order
        ) order by ot.sort_order, ot.id)
        from public.order_types ot
        where ot.shop_id = p_shop_id
      ), '[]'::jsonb),
      'paymentMethods', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', pm.id,
          'shopId', pm.shop_id,
          'displayName', pm.display_name,
          'logicType', pm.logic_type,
          'requiresReconciliation', pm.requires_reconciliation,
          'active', pm.active,
          'sortOrder', pm.sort_order
        ) order by pm.sort_order, pm.id)
        from public.payment_methods pm
        where pm.shop_id = p_shop_id
      ), '[]'::jsonb),
      'deliveryZones', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', dz.id,
          'shopId', dz.shop_id,
          'name', dz.name,
          'feeMinor', dz.fee_minor,
          'active', dz.active,
          'sortOrder', dz.sort_order
        ) order by dz.sort_order, dz.id)
        from public.delivery_zones dz
        where dz.shop_id = p_shop_id
      ), '[]'::jsonb)
    ),
    'inventoryItems', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ii.id,
        'shopId', ii.shop_id,
        'name', ii.name,
        'unitLabel', ii.unit_label,
        'trackingMode', ii.tracking_mode,
        'active', ii.active
      ) order by ii.name, ii.id)
      from public.inventory_items ii
      where ii.shop_id = p_shop_id
    ), '[]'::jsonb)
  );
$$;

create or replace function private.validate_admin_catalog_bundle_v1(
  p_shop_id uuid,
  p_bundle jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_snapshot jsonb;
  v_count bigint;
  v_distinct_count bigint;
begin
  if jsonb_typeof(p_bundle) <> 'object' then
    raise exception 'TUX_ADMIN_CATALOG_BUNDLE_INVALID';
  end if;
  v_snapshot := p_bundle -> 'snapshot';
  if jsonb_typeof(v_snapshot) <> 'object' then
    raise exception 'TUX_ADMIN_CATALOG_SNAPSHOT_INVALID';
  end if;
  if coalesce(v_snapshot ->> 'shopId', '') <> p_shop_id::text then
    raise exception 'TUX_ADMIN_CATALOG_SHOP_MISMATCH';
  end if;

  if coalesce(jsonb_typeof(v_snapshot -> 'categories'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'products'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'modifiers'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'productModifierLinks'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'comboBeverageOptions'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'recipeLines'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'orderTypes'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'paymentMethods'), '') <> 'array'
    or coalesce(jsonb_typeof(v_snapshot -> 'deliveryZones'), '') <> 'array'
    or coalesce(jsonb_typeof(p_bundle -> 'inventoryItems'), '') <> 'array' then
    raise exception 'TUX_ADMIN_CATALOG_ARRAYS_REQUIRED';
  end if;

  select count(*), count(distinct x.id)
    into v_count, v_distinct_count
  from jsonb_to_recordset(v_snapshot -> 'categories') as x(id uuid, "shopId" uuid);
  if v_count <> v_distinct_count then raise exception 'TUX_ADMIN_CATALOG_DUPLICATE_CATEGORY'; end if;
  if exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'categories') as x(id uuid, "shopId" uuid)
    where x.id is null or x."shopId" is distinct from p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_CATEGORY_INVALID'; end if;
  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'categories') as x(id uuid)
    join public.menu_categories c on c.id = x.id
    where c.shop_id <> p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_CATEGORY_CROSS_SHOP'; end if;

  select count(*), count(distinct x.id)
    into v_count, v_distinct_count
  from jsonb_to_recordset(v_snapshot -> 'products') as x(id uuid, "shopId" uuid);
  if v_count <> v_distinct_count then raise exception 'TUX_ADMIN_CATALOG_DUPLICATE_PRODUCT'; end if;
  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'products') as x(
      id uuid, "shopId" uuid, "categoryId" uuid, "priceMinor" bigint
    )
    where x.id is null or x."shopId" is distinct from p_shop_id
      or x."categoryId" is null or x."priceMinor" is null or x."priceMinor" < 0
  ) then raise exception 'TUX_ADMIN_CATALOG_PRODUCT_INVALID'; end if;
  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'products') as x(id uuid)
    join public.products p on p.id = x.id
    where p.shop_id <> p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_PRODUCT_CROSS_SHOP'; end if;
  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'products') as p("categoryId" uuid)
    left join jsonb_to_recordset(v_snapshot -> 'categories') as c(id uuid)
      on c.id = p."categoryId"
    where c.id is null
  ) then raise exception 'TUX_ADMIN_CATALOG_PRODUCT_CATEGORY_INVALID'; end if;

  select count(*), count(distinct x.id)
    into v_count, v_distinct_count
  from jsonb_to_recordset(v_snapshot -> 'modifiers') as x(id uuid, "shopId" uuid);
  if v_count <> v_distinct_count then raise exception 'TUX_ADMIN_CATALOG_DUPLICATE_MODIFIER'; end if;
  if exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'modifiers') as x(
      id uuid, "shopId" uuid, "standaloneProductId" uuid, "priceMinor" bigint
    )
    where x.id is null or x."shopId" is distinct from p_shop_id
      or x."priceMinor" is null or x."priceMinor" < 0
      or (
        x."standaloneProductId" is not null and not exists (
          select 1 from jsonb_to_recordset(v_snapshot -> 'products') as p(id uuid)
          where p.id = x."standaloneProductId"
        )
      )
  ) then raise exception 'TUX_ADMIN_CATALOG_MODIFIER_INVALID'; end if;
  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'modifiers') as x(id uuid)
    join public.modifiers m on m.id = x.id
    where m.shop_id <> p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_MODIFIER_CROSS_SHOP'; end if;

  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'productModifierLinks') as x(
      "shopId" uuid, "productId" uuid, "modifierId" uuid, "maxQuantity" integer
    )
    where x."shopId" is distinct from p_shop_id
      or not exists (
        select 1 from jsonb_to_recordset(v_snapshot -> 'products') as p(id uuid)
        where p.id = x."productId"
      )
      or not exists (
        select 1 from jsonb_to_recordset(v_snapshot -> 'modifiers') as m(id uuid)
        where m.id = x."modifierId"
      )
      or (x."maxQuantity" is not null and x."maxQuantity" <= 0)
  ) then raise exception 'TUX_ADMIN_CATALOG_PRODUCT_MODIFIER_INVALID'; end if;

  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'comboBeverageOptions') as x(
      "shopId" uuid, "comboProductId" uuid, "beverageProductId" uuid
    )
    where x."shopId" is distinct from p_shop_id
      or x."comboProductId" = x."beverageProductId"
      or not exists (
        select 1 from jsonb_to_recordset(v_snapshot -> 'products') as p(id uuid, "isCombo" boolean)
        where p.id = x."comboProductId" and p."isCombo" = true
      )
      or not exists (
        select 1 from jsonb_to_recordset(v_snapshot -> 'products') as p(id uuid)
        where p.id = x."beverageProductId"
      )
  ) then raise exception 'TUX_ADMIN_CATALOG_COMBO_INVALID'; end if;

  select count(*), count(distinct x.id)
    into v_count, v_distinct_count
  from jsonb_to_recordset(p_bundle -> 'inventoryItems') as x(id uuid, "shopId" uuid);
  if v_count <> v_distinct_count then raise exception 'TUX_ADMIN_CATALOG_DUPLICATE_INVENTORY_ITEM'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_bundle -> 'inventoryItems') as x(id uuid, "shopId" uuid)
    where x.id is null or x."shopId" is distinct from p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_INVENTORY_ITEM_INVALID'; end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_bundle -> 'inventoryItems') as x(id uuid)
    join public.inventory_items i on i.id = x.id
    where i.shop_id <> p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_INVENTORY_CROSS_SHOP'; end if;

  if exists (
    select 1
    from jsonb_to_recordset(v_snapshot -> 'recipeLines') as x(
      "shopId" uuid, "productId" uuid, "inventoryItemId" uuid, "quantityMicros" bigint
    )
    where x."shopId" is distinct from p_shop_id
      or x."quantityMicros" is null or x."quantityMicros" <= 0
      or not exists (
        select 1 from jsonb_to_recordset(v_snapshot -> 'products') as p(id uuid)
        where p.id = x."productId"
      )
      or not exists (
        select 1 from jsonb_to_recordset(p_bundle -> 'inventoryItems') as i(id uuid)
        where i.id = x."inventoryItemId"
      )
  ) then raise exception 'TUX_ADMIN_CATALOG_RECIPE_INVALID'; end if;

  if exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'orderTypes') as x(id uuid, "shopId" uuid)
    where x.id is null or x."shopId" is distinct from p_shop_id
  ) or exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'paymentMethods') as x(id uuid, "shopId" uuid)
    where x.id is null or x."shopId" is distinct from p_shop_id
  ) or exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'deliveryZones') as x(id uuid, "shopId" uuid)
    where x.id is null or x."shopId" is distinct from p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_CONFIG_ENTITY_INVALID'; end if;

  if exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'orderTypes') as x(id uuid)
    join public.order_types ot on ot.id = x.id where ot.shop_id <> p_shop_id
  ) or exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'paymentMethods') as x(id uuid)
    join public.payment_methods pm on pm.id = x.id where pm.shop_id <> p_shop_id
  ) or exists (
    select 1 from jsonb_to_recordset(v_snapshot -> 'deliveryZones') as x(id uuid)
    join public.delivery_zones dz on dz.id = x.id where dz.shop_id <> p_shop_id
  ) then raise exception 'TUX_ADMIN_CATALOG_CONFIG_CROSS_SHOP'; end if;
  perform private.assert_catalog_ingredient_removals_v1(p_bundle);
end;
$$;

create or replace function public.read_catalog_public_v1(p_shop_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with live_categories as (
    select c.* from public.menu_categories c where c.shop_id=p_shop_id and c.active
  ), live_products as (
    select p.* from public.products p join live_categories c on c.id=p.category_id
    where p.shop_id=p_shop_id and p.active
  ), live_modifiers as (
    select m.* from public.modifiers m
    where m.shop_id=p_shop_id and m.active and
      (m.standalone_product_id is null or exists(select 1 from live_products p where p.id=m.standalone_product_id))
  )
  select case
    when s.id is null then null
    else jsonb_build_object(
      'shop', jsonb_build_object('id', s.id, 'active', s.active),
      'categories', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', c.id,
            'shop_id', c.shop_id,
            'slug', c.slug,
            'name', c.name,
            'description', c.description,
            'active', c.active,
            'sort_order', c.sort_order
          ) order by c.sort_order, c.id
        )
        from live_categories c
      ), '[]'::jsonb),
      'products', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', p.id,
            'shop_id', p.shop_id,
            'category_id', p.category_id,
            'slug', p.slug,
            'name', p.name,
            'description', p.description,
            'price_minor', p.price_minor,
            'image_key', p.image_key,
            'family', p.family,
            'best_seller', p.best_seller,
            'active', p.active,
            'sold_out', p.sold_out,
            'is_combo', p.is_combo,
            'sort_order', p.sort_order
          ) || case when p.removable_ingredients='[]'::jsonb then '{}'::jsonb else jsonb_build_object('removable_ingredients',(select jsonb_agg(jsonb_build_object('id',x.value->'id','label',x.value->'label') order by x.ordinal) from jsonb_array_elements(p.removable_ingredients) with ordinality x(value,ordinal))) end order by p.category_id, p.sort_order, p.id
        )
        from live_products p
      ), '[]'::jsonb),
      'modifiers', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', m.id,
            'shop_id', m.shop_id,
            'name', m.name,
            'price_minor', m.price_minor,
            'standalone_product_id', m.standalone_product_id,
            'active', m.active,
            'sort_order', m.sort_order
          ) order by m.sort_order, m.id
        )
        from live_modifiers m
      ), '[]'::jsonb),
      'productModifierLinks', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'shop_id', pm.shop_id,
            'product_id', pm.product_id,
            'modifier_id', pm.modifier_id,
            'max_quantity', pm.max_quantity,
            'sort_order', pm.sort_order
          ) order by pm.product_id, pm.sort_order, pm.modifier_id
        )
        from public.product_modifiers pm
        join live_products p on p.id=pm.product_id
        join live_modifiers m on m.id=pm.modifier_id
        where pm.shop_id = p_shop_id
      ), '[]'::jsonb),
      'comboBeverageOptions', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'shop_id', cbo.shop_id,
            'combo_product_id', cbo.combo_product_id,
            'beverage_product_id', cbo.beverage_product_id,
            'sort_order', cbo.sort_order
          ) order by cbo.combo_product_id, cbo.sort_order, cbo.beverage_product_id
        )
        from public.combo_beverage_options cbo
        join live_products cp on cp.id=cbo.combo_product_id
        join live_products bp on bp.id=cbo.beverage_product_id
        where cbo.shop_id = p_shop_id
      ), '[]'::jsonb)
    )
  end
  from (
    select sh.id, sh.active
    from public.shops sh
    where sh.id = p_shop_id and sh.active = true
  ) s
  right join (select 1) anchor on true;
$$;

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

  -- The new line-level immutable selection may omit only an exact configured
  -- base recipe row. For ONLINE, require exact request identity and line evidence
  -- even if an old terminal drops the new property (default [] is legacy only).
  begin
    perform private.assert_order_line_ingredient_removals_v1(v_bundle,p_envelope#>'{payload,order,items}');
    if p_envelope#>>'{payload,order,source}'='ONLINE' then
      perform private.assert_online_ingredient_removal_binding_v1(p_shop_id,p_envelope#>'{payload,order}');
    end if;
  exception when others then raise exception 'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH';end;

  with order_items as (
    select item.value as item
    from jsonb_array_elements(p_envelope #> '{payload,order,items}') item
  ),
  product_uses as (
    select
      (item ->> 'productId')::uuid as product_id,
      (item ->> 'quantity')::numeric as multiplier,
      coalesce(item->'removedIngredients','[]'::jsonb) as removals
    from order_items

    union all

    select
      (beverage.value ->> 'productId')::uuid,
      1::numeric, '[]'::jsonb
    from order_items
    cross join lateral jsonb_array_elements(
      coalesce(item -> 'comboBeverages', '[]'::jsonb)
    ) beverage

    union all

    select
      (modifier_definition.value ->> 'standaloneProductId')::uuid,
      ((modifier.value ->> 'quantity')::numeric * (item ->> 'quantity')::numeric), '[]'::jsonb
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
    where not exists(select 1 from jsonb_array_elements(product_uses.removals) r where r->>'inventoryItemId'=recipe.value->>'inventoryItemId')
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

create or replace function public.read_tux_menu_customer_thermal_receipt_v1(p_order_number text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare
 v_owner uuid:=auth.uid();
 v_order public.orders%rowtype;
 v_snapshot jsonb;
 v_intent jsonb;
 v_payments jsonb;
 v_number bigint;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1() or not exists(
   select 1 from public.menu_customer_profiles where user_id=v_owner
 ) then raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';end if;
 if p_order_number is null or p_order_number !~ '^ON-[1-9][0-9]{0,18}$'
 or substring(p_order_number from 4)::numeric>9223372036854775807 then return null;end if;
 v_number:=substring(p_order_number from 4)::bigint;
 -- The immutable authenticated subject is the sole ownership authority.
 -- Duplicate numbers across shops cannot select an arbitrary receipt.
 begin
 select o.* into strict v_order
 from public.online_order_requests r
 join private.tux_online_order_public_tracking t on t.request_id=r.id and t.shop_id=r.shop_id
 join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
 where r.customer_auth_user_id=v_owner and t.order_number=v_number
 and r.status='ACCEPTED' and o.source='ONLINE' and o.status in ('ACTIVE','DONE');
 exception when no_data_found or too_many_rows then return null;end;
 v_snapshot:=v_order.snapshot_json;
 if jsonb_typeof(v_snapshot) is distinct from 'object'
    or jsonb_typeof(v_snapshot->'items') is distinct from 'array'
    or v_snapshot->>'status' is distinct from v_order.status
    or (v_snapshot->>'onlineOrderNumber' is not null and v_snapshot->>'onlineOrderNumber'<>p_order_number)
 then return null;end if;
 if v_order.status='ACTIVE' then
   -- Undo retains immutable tender history. Never call it paid or unpaid until
   -- canonical settlement is reinstated. Historic non-deferred orders are
   -- also withheld until there is unambiguous canonical settlement.
   if jsonb_typeof(v_snapshot->'onlinePaymentIntent') is distinct from 'object'
      or v_snapshot ? 'onlinePaymentSettlement' or exists(select 1 from public.payments where order_id=v_order.id and shop_id=v_order.shop_id)
      or v_snapshot->'payments' is distinct from '[]'::jsonb then return null;end if;
   v_intent:=jsonb_build_object('paymentAllocations',v_snapshot#>'{onlinePaymentIntent,paymentAllocations}');
   v_payments:='[]'::jsonb;
 else
   if v_snapshot ? 'onlinePaymentIntent' and not(v_snapshot ? 'onlinePaymentSettlement') then return null;end if;
   -- Financially authoritative tender rows, not request estimates.
   select coalesce(jsonb_agg(jsonb_build_object('method',jsonb_build_object('label',payment_method_label_snapshot),
    'allocatedMinor',allocated_minor,'receivedMinor',received_minor,'changeMinor',change_minor) order by part_index),'[]'::jsonb)
   into v_payments from public.payments where order_id=v_order.id and shop_id=v_order.shop_id;
   if coalesce((select sum((p->>'allocatedMinor')::numeric) from jsonb_array_elements(v_payments) p),0)<>v_order.total_minor then return null;end if;
 end if;
 return jsonb_build_object('schemaVersion',1,'orderNumber',p_order_number,'status',v_order.status,
 'order',jsonb_build_object(
   'displayOrderLabel',p_order_number,'operatorName',v_order.operator_name_snapshot,'createdAt',v_order.created_at,
   'fulfillment',jsonb_build_object('behavior',v_order.order_type_behavior_snapshot,'orderTypeLabel',v_order.order_type_label_snapshot,
    'delivery',case when v_order.order_type_behavior_snapshot='DELIVERY' then jsonb_build_object(
      'customerName',v_order.customer_name_snapshot,'normalizedPhone',v_order.normalized_phone_snapshot,
      'address',v_order.address_snapshot,'zoneLabel',v_order.delivery_zone_label_snapshot) else null end),
   'onlineCustomer',case when jsonb_typeof(v_snapshot->'onlineCustomer')='object' then jsonb_build_object(
      'name',v_snapshot#>'{onlineCustomer,name}','normalizedPhone',v_snapshot#>'{onlineCustomer,normalizedPhone}') else null end,
   'receiptSnapshot',case when jsonb_typeof(v_snapshot->'receiptSnapshot')='object' then jsonb_build_object(
      'shopDisplayName',v_snapshot#>'{receiptSnapshot,shopDisplayName}','address',v_snapshot#>'{receiptSnapshot,address}',
      'contactPhone',v_snapshot#>'{receiptSnapshot,contactPhone}','footer',v_snapshot#>'{receiptSnapshot,footer}') else null end,
   'items', (select coalesce(jsonb_agg(jsonb_build_object(
     'productName',i->'productName','unitPriceMinor',i->'unitPriceMinor','quantity',i->'quantity','itemNote',i->'itemNote',
     'removedIngredients',(select coalesce(jsonb_agg(jsonb_build_object('label',r.value->'label') order by r.ordinal),'[]'::jsonb) from jsonb_array_elements(coalesce(i->'removedIngredients','[]'::jsonb)) with ordinality r(value,ordinal)),
     'modifiers',(select coalesce(jsonb_agg(jsonb_build_object('label',m->'label','quantity',m->'quantity','unitPriceMinor',m->'unitPriceMinor') order by mi),'[]'::jsonb)
                 from jsonb_array_elements(i->'modifiers') with ordinality as modifiers(m,mi)),
     'comboBeverages',(select coalesce(jsonb_agg(jsonb_build_object('productId',d->'productId','label',d->'label') order by di),'[]'::jsonb)
                 from jsonb_array_elements(i->'comboBeverages') with ordinality as drinks(d,di))) order by ii),'[]'::jsonb)
     from jsonb_array_elements(v_snapshot->'items') with ordinality as items(i,ii)),
   'orderNote',v_order.order_note,'itemsSubtotalMinor',v_order.items_subtotal_minor,
   'discountMinor',v_order.discount_minor,'deliveryFeeMinor',v_order.final_delivery_fee_minor,
   'serviceChargeMinor',v_order.service_charge_minor,'taxMinor',v_order.tax_minor,
   'checkoutSnapshot',case when jsonb_typeof(v_snapshot->'checkoutSnapshot')='object' then jsonb_build_object(
       'serviceChargeBps',v_snapshot#>'{checkoutSnapshot,serviceChargeBps}','taxBps',v_snapshot#>'{checkoutSnapshot,taxBps}') else null end,
   'totalMinor',v_order.total_minor,'onlinePaymentIntent',v_intent,'payments',v_payments));
end $$;

create or replace function public.read_tux_menu_customer_history_v1(
 p_before_created_at timestamptz default null,p_before_id uuid default null,p_limit integer default 20
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_owner uuid:=auth.uid(); v_limit integer:=coalesce(p_limit,20); v_result jsonb;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1()
  or not exists(select 1 from public.menu_customer_profiles where user_id=v_owner) then
  raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';
 end if;
 if (p_before_created_at is null)<>(p_before_id is null) or v_limit<1 or v_limit>50 then
  raise exception 'TUX_MENU_HISTORY_INVALID_CURSOR' using errcode='22023';
 end if;
 with selected as materialized (
  select r.id,r.created_at,r.items_subtotal_minor,r.trusted_items
  from public.online_order_requests r
  where r.customer_auth_user_id=v_owner and (p_before_created_at is null or (r.created_at,r.id)<(p_before_created_at,p_before_id))
  order by r.created_at desc,r.id desc limit (v_limit+1)
 ), numbered as (
  select s.*,row_number() over(order by s.created_at desc,s.id desc) as rn from selected s
 ), projected as (
  select n.id,n.created_at,n.rn,
   coalesce(private.read_tux_online_order_public_status_v1(n.id),'{}'::jsonb) ||
   jsonb_build_object('createdAt',n.created_at,'estimatedItemsSubtotalMinor',n.items_subtotal_minor,
    'items',coalesce((select jsonb_agg(jsonb_build_object('productName',i->>'productName','quantity',i->'quantity') || case when coalesce(i->'removedIngredients','[]'::jsonb)='[]'::jsonb then '{}'::jsonb else jsonb_build_object('removedIngredients',(select jsonb_agg(jsonb_build_object('label',r.value->'label') order by r.ordinal) from jsonb_array_elements(i->'removedIngredients') with ordinality r(value,ordinal))) end)
     from jsonb_array_elements(n.trusted_items) i
     where jsonb_typeof(i->'productName')='string' and jsonb_typeof(i->'quantity')='number'),'[]'::jsonb)) as summary
  from numbered n where n.rn<=v_limit
 )
 select jsonb_build_object('schemaVersion',1,'orders',
  coalesce((select jsonb_agg(summary order by created_at desc,id desc) from projected),'[]'::jsonb),
  'nextCursor',case when (select count(*) from selected)>v_limit then
   (select jsonb_build_object('createdAt',created_at,'requestId',id) from projected where rn=v_limit) else null end)
 into v_result;
 return v_result;
end $$;

-- Coverage checks use the same immutable historical base removal. A genuinely
-- missing recipe remains unknown; explicitly removed mapped rows are not missing costs.
create or replace function private.order_recipe_cost_coverage_missing_v1(
  p_shop_id uuid,p_order_id uuid,p_configuration_version integer
) returns boolean language sql stable
set search_path=pg_catalog,public as $$
  select case when p_configuration_version is null then exists(
    select 1 from public.order_items oi where oi.shop_id=p_shop_id and oi.order_id=p_order_id
  ) else (
  with recipe_snapshot as (
    select s.bundle_json #> '{snapshot,recipeLines}' recipe_lines,
           s.bundle_json #> '{snapshot,modifiers}' modifiers
      from public.operations_configuration_snapshots s
      where s.shop_id=p_shop_id and s.version=p_configuration_version
  ), product_uses as (
    select oi.product_id,oi.quantity::numeric quantity,coalesce(oi.snapshot_json->'removedIngredients','[]'::jsonb) removals
      from public.order_items oi where oi.shop_id=p_shop_id and oi.order_id=p_order_id
    union all
    select ob.beverage_product_id,1::numeric,'[]'::jsonb
      from public.order_items oi join public.order_item_combo_beverages ob
        on ob.order_item_id=oi.id and ob.shop_id=oi.shop_id
      where oi.shop_id=p_shop_id and oi.order_id=p_order_id
    union all
    select (md.value->>'standaloneProductId')::uuid,(om.quantity::numeric*oi.quantity),'[]'::jsonb
      from public.order_items oi join public.order_item_modifiers om
        on om.order_item_id=oi.id and om.shop_id=oi.shop_id
      cross join recipe_snapshot rs
      join lateral jsonb_array_elements(case when jsonb_typeof(rs.modifiers)='array'
        then rs.modifiers else '[]'::jsonb end) md
        on md.value->>'id'=om.modifier_id::text
      where oi.shop_id=p_shop_id and oi.order_id=p_order_id
        and md.value->>'standaloneProductId' is not null
  ), recipes as (
    select pu.product_id,(rl.value->>'inventoryItemId')::uuid item_id,
           (rl.value->>'quantityMicros')::numeric*pu.quantity required, exists(select 1 from jsonb_array_elements(pu.removals) r where r->>'inventoryItemId'=rl.value->>'inventoryItemId') omitted
      from product_uses pu cross join recipe_snapshot rs
      join lateral jsonb_array_elements(case when jsonb_typeof(rs.recipe_lines)='array'
        then rs.recipe_lines else '[]'::jsonb end) rl
        on rl.value->>'productId'=pu.product_id::text
      where (rl.value->>'quantityMicros')::numeric>0
  ), expected as (
    select item_id,sum(required) required from recipes where not omitted group by item_id
  )
  select exists (
    select 1 from product_uses pu
      where not exists(select 1 from recipes r where r.product_id=pu.product_id)
  ) or exists (
    select 1 from expected ex
      where ex.required > coalesce((
        select sum(-m.quantity_delta_micros::numeric)
        from public.inventory_movements m
        where m.shop_id=p_shop_id and m.order_id=p_order_id and m.inventory_item_id=ex.item_id
          and m.movement_type='ORDER_CONSUMPTION' and m.unit_cost_minor is not null
      ),0)
  )
  ) end;
$$;

create or replace function private.simple_report_missing_recipe_count_v1(p_business uuid,p_shop uuid,p_from date,p_to date)
returns bigint language sql stable set search_path=pg_catalog,public,private as $$
  with paid_orders as materialized (
    select distinct o.id,o.configuration_version
    from private.simple_sales_facts_v1(p_business,p_shop,p_from,p_to) f
    join public.orders o on o.id=f.order_id and o.shop_id=p_shop
    where f.paid and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
  ), versions as (
    select distinct configuration_version from paid_orders where configuration_version is not null
  ), snapshots as materialized (
    select s.version,s.bundle_json #> '{snapshot,recipeLines}' recipe_lines,
      s.bundle_json #> '{snapshot,modifiers}' modifiers
    from public.operations_configuration_snapshots s join versions v on v.configuration_version=s.version
    where s.shop_id=p_shop
  ), recipe_defs as materialized (
    select s.version,rl.value->>'productId' product_id,rl.value->>'inventoryItemId' item_id,
      (rl.value->>'quantityMicros')::numeric quantity
    from snapshots s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.recipe_lines)='array' then s.recipe_lines else '[]'::jsonb end) rl
    where (rl.value->>'quantityMicros')::numeric>0
  ), modifier_defs as materialized (
    select s.version,md.value->>'id' modifier_id,md.value->>'standaloneProductId' product_id
    from snapshots s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.modifiers)='array' then s.modifiers else '[]'::jsonb end) md
    where md.value->>'standaloneProductId' is not null
  ), product_uses as materialized (
    select o.id order_id,o.configuration_version version,oi.product_id,oi.quantity::numeric quantity,coalesce(oi.snapshot_json->'removedIngredients','[]'::jsonb) removals
    from paid_orders o join public.order_items oi on oi.order_id=o.id and oi.shop_id=p_shop
    union all
    select o.id,o.configuration_version,ob.beverage_product_id,1::numeric,'[]'::jsonb
    from paid_orders o join public.order_items oi on oi.order_id=o.id and oi.shop_id=p_shop
    join public.order_item_combo_beverages ob on ob.order_item_id=oi.id and ob.shop_id=oi.shop_id
    union all
    select o.id,o.configuration_version,md.product_id::uuid,om.quantity::numeric*oi.quantity,'[]'::jsonb
    from paid_orders o join public.order_items oi on oi.order_id=o.id and oi.shop_id=p_shop
    join public.order_item_modifiers om on om.order_item_id=oi.id and om.shop_id=oi.shop_id
    join modifier_defs md on md.version=o.configuration_version and md.modifier_id=om.modifier_id::text
  ), expected as (
    select pu.order_id,r.item_id::uuid item_id,sum(r.quantity*pu.quantity) required
    from product_uses pu join recipe_defs r on r.version=pu.version and r.product_id=pu.product_id::text
    where not exists(select 1 from jsonb_array_elements(pu.removals) x where x->>'inventoryItemId'=r.item_id)
    group by pu.order_id,r.item_id::uuid
  ), known_consumption as (
    select m.order_id,m.inventory_item_id item_id,sum(-m.quantity_delta_micros::numeric) consumed
    from paid_orders o join public.inventory_movements m on m.order_id=o.id and m.shop_id=p_shop
    where m.movement_type='ORDER_CONSUMPTION' and m.unit_cost_minor is not null
    group by m.order_id,m.inventory_item_id
  ), missing as (
    select pu.order_id from product_uses pu where not exists(
      select 1 from recipe_defs r where r.version=pu.version and r.product_id=pu.product_id::text)
    union
    select ex.order_id from expected ex left join known_consumption k on k.order_id=ex.order_id and k.item_id=ex.item_id
    where ex.required>coalesce(k.consumed,0)
  )
  select count(*) from missing;
$$;

commit;
