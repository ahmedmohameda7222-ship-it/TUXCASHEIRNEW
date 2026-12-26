-- A single delivery-zone source for Admin and Operations; preserve historical IDs.
alter table public.delivery_zones add column deleted_at timestamptz;
alter table public.delivery_zones add constraint delivery_zone_deleted_inactive_ck check(deleted_at is null or not active);
alter table public.delivery_zones drop constraint if exists delivery_zones_shop_id_name_key;
create unique index delivery_zones_live_name_unique on public.delivery_zones(shop_id,name) where deleted_at is null;
create index delivery_zones_live_order_idx on public.delivery_zones(shop_id,sort_order,id) where deleted_at is null;

create function private.delivery_zone_snapshot_v2(p_shop uuid) returns jsonb language sql stable security definer
set search_path=pg_catalog,public,private as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'shopId',shop_id,'name',name,'feeMinor',fee_minor,'active',active,'sortOrder',sort_order)
 order by sort_order,id),'[]'::jsonb) from public.delivery_zones where shop_id=p_shop and deleted_at is null;
$$;
revoke all on function private.delivery_zone_snapshot_v2(uuid) from public,anon,authenticated,service_role;

-- Every newly published Operations snapshot uses canonical live zone rows; stale
-- settings drafts/catalog bundles cannot reinstate old/deleted fee settings.
create function private.canonical_delivery_zone_snapshot_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
 new.bundle_json:=jsonb_set(new.bundle_json,'{snapshot,deliveryZones}',private.delivery_zone_snapshot_v2(new.shop_id),true);
 if jsonb_typeof(new.bundle_json#>'{snapshot,settings,values}')='object' then
  new.bundle_json:=jsonb_set(new.bundle_json,array['snapshot','settings','values','checkout.allowDeliveryFeeOverride'],'false'::jsonb,true);
 end if;
 return new;
end $$;
revoke all on function private.canonical_delivery_zone_snapshot_v2() from public,anon,authenticated,service_role;
create trigger canonical_delivery_zone_snapshot_v2 before insert on public.operations_configuration_snapshots
for each row execute function private.canonical_delivery_zone_snapshot_v2();

create function private.publish_delivery_zone_snapshot_v2(p_shop uuid) returns bigint language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_previous public.operations_configuration_snapshots%rowtype;v_version bigint;v_bundle jsonb;
begin
 select * into v_previous from public.operations_configuration_snapshots where shop_id=p_shop order by version desc limit 1 for update;
 if not found then return null;end if;
 v_version:=v_previous.version+1;
 v_bundle:=jsonb_set(jsonb_set(v_previous.bundle_json,'{snapshot,version}',to_jsonb(v_version),true),'{snapshot,updatedAt}',to_jsonb(now()),true);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at,published_by_auth_user_id)
 values(p_shop,v_version,v_bundle,now(),null);
 return v_version;
end $$;
revoke all on function private.publish_delivery_zone_snapshot_v2(uuid) from public,anon,authenticated,service_role;

create function public.manage_admin_delivery_zone_v2(p_employee_id uuid,p_shop_id uuid,p_zone_id uuid,p_expected_version bigint,
 p_name text,p_fee_minor bigint,p_active boolean,p_delete boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_role text; v_authorized boolean; v_zone public.delivery_zones%rowtype; v_id uuid;v_version bigint;v_snapshot bigint;
begin
 select a.authorized,a.employee_role into v_authorized,v_role from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'delivery.manage') a;
 if not coalesce(v_authorized,false) then raise exception 'TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED';end if;
 if v_role is distinct from 'OWNER' then return jsonb_build_object('ok',false,'code','delivery_zone_owner_required');end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
 if not exists(select 1 from public.operations_configuration_snapshots where shop_id=p_shop_id) then return jsonb_build_object('ok',false,'code','delivery_configuration_not_ready');end if;
 if not p_delete and (nullif(btrim(p_name),'') is null or length(btrim(p_name))>160 or p_fee_minor is null or p_fee_minor not between 0 and 9007199254740991 or p_active is null) then
  return jsonb_build_object('ok',false,'code','invalid_delivery_zone');end if;
 if p_zone_id is not null then
  select * into v_zone from public.delivery_zones where id=p_zone_id and shop_id=p_shop_id and deleted_at is null for update;
  if not found then return jsonb_build_object('ok',false,'code','delivery_zone_not_found');end if;
  if v_zone.admin_version is distinct from p_expected_version then return jsonb_build_object('ok',false,'code','stale_delivery_zone_version','currentVersion',v_zone.admin_version);end if;
 elsif p_delete or p_expected_version is not null then return jsonb_build_object('ok',false,'code','invalid_delivery_zone');end if;
 if not p_delete and exists(select 1 from public.delivery_zones where shop_id=p_shop_id and deleted_at is null and lower(name)=lower(btrim(p_name)) and id is distinct from p_zone_id) then
  return jsonb_build_object('ok',false,'code','delivery_zone_name_conflict');end if;
 if p_delete then
  update public.delivery_zones set active=false,deleted_at=now(),admin_version=admin_version+1,updated_at=now() where id=p_zone_id returning id,admin_version into v_id,v_version;
 elsif p_zone_id is null then
  insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order,boundary_json,priority,minimum_order_minor,fallback_shop_id,fallback_enabled,admin_version)
  values(gen_random_uuid(),p_shop_id,btrim(p_name),p_fee_minor,p_active,coalesce((select max(sort_order)+1 from public.delivery_zones where shop_id=p_shop_id),0),null,0,0,null,false,1)
  returning id,admin_version into v_id,v_version;
 else
  update public.delivery_zones set name=btrim(p_name),fee_minor=p_fee_minor,active=p_active,boundary_json=null,priority=0,minimum_order_minor=0,fallback_shop_id=null,fallback_enabled=false,admin_version=admin_version+1,updated_at=now()
  where id=p_zone_id returning id,admin_version into v_id,v_version;
 end if;
 v_snapshot:=private.publish_delivery_zone_snapshot_v2(p_shop_id);
 return jsonb_build_object('ok',true,'zoneId',v_id,'version',v_version,'configurationVersion',v_snapshot);
end $$;
revoke all on function public.manage_admin_delivery_zone_v2(uuid,uuid,uuid,bigint,text,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.manage_admin_delivery_zone_v2(uuid,uuid,uuid,bigint,text,bigint,boolean,boolean) to service_role;
-- Old writes are retired from the application service role; historical records remain.
revoke execute on function public.upsert_admin_delivery_zone_v1(uuid,uuid,uuid,bigint,text,bigint,bigint,integer,boolean,jsonb,uuid,boolean) from service_role;
revoke execute on function public.upsert_admin_delivery_rider_v1(uuid,uuid,uuid,bigint,text,text,boolean,text) from service_role;
revoke execute on function public.transition_admin_delivery_order_v1(uuid,uuid,uuid,uuid,bigint,text,text,text) from service_role;

-- Public website ordering is pickup-only until delivery is explicitly reenabled in
-- a later rollout. Existing idempotency receipts and processing/accepted orders remain.
create function private.reject_new_public_delivery_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
 if new.fulfillment_preference='DELIVERY' then raise exception 'TUX_PUBLIC_DELIVERY_TEMPORARILY_DISABLED';end if;
 return new;
end $$;
revoke all on function private.reject_new_public_delivery_v2() from public,anon,authenticated,service_role;
create trigger reject_new_public_delivery_v2 before insert on public.online_order_requests for each row execute function private.reject_new_public_delivery_v2();

create or replace function public.publish_tux_operations_configuration(
  p_shop_id uuid,
  p_version integer,
  p_bundle_json jsonb,
  p_published_by_auth_user_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_snapshot jsonb;
  v_updated_at timestamptz;
begin
  if p_shop_id is null or not exists (select 1 from public.shops where id = p_shop_id and active) then
    raise exception 'TUX_CONFIGURATION_SHOP_INVALID';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop_id::text,0));
  if p_version <= 0 then raise exception 'TUX_CONFIGURATION_VERSION_INVALID'; end if;
  if jsonb_typeof(p_bundle_json) <> 'object' then raise exception 'TUX_CONFIGURATION_BUNDLE_INVALID'; end if;

  v_snapshot := p_bundle_json -> 'snapshot';
  if jsonb_typeof(v_snapshot) <> 'object' then raise exception 'TUX_CONFIGURATION_SNAPSHOT_INVALID'; end if;
  if coalesce(v_snapshot ->> 'shopId', '') <> p_shop_id::text then
    raise exception 'TUX_CONFIGURATION_SHOP_MISMATCH';
  end if;
  if coalesce((v_snapshot ->> 'version')::integer, -1) <> p_version then
    raise exception 'TUX_CONFIGURATION_VERSION_MISMATCH';
  end if;
  v_updated_at := (v_snapshot ->> 'updatedAt')::timestamptz;

  if exists (
    select 1 from public.operations_configuration_snapshots
    where shop_id = p_shop_id and version >= p_version
  ) then
    raise exception 'TUX_CONFIGURATION_VERSION_NOT_MONOTONIC';
  end if;

  update public.menu_categories set active = false, updated_at = v_updated_at where shop_id = p_shop_id;
  update public.products set active = false, updated_at = v_updated_at where shop_id = p_shop_id;
  update public.modifiers set active = false, updated_at = v_updated_at where shop_id = p_shop_id;
  update public.inventory_items set active = false, updated_at = v_updated_at where shop_id = p_shop_id;
  update public.order_types set active = false, updated_at = v_updated_at where shop_id = p_shop_id;
  update public.payment_methods set active = false, updated_at = v_updated_at where shop_id = p_shop_id;
  -- Delivery zone rows are independently owned by Admin delivery zone authority.

  insert into public.menu_categories(id, shop_id, name, sort_order, active, updated_at)
  select x.id, x."shopId", x.name, x."sortOrder", x.active, v_updated_at
  from jsonb_to_recordset(v_snapshot -> 'categories') as x(
    id uuid, "shopId" uuid, name text, "sortOrder" integer, active boolean
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    name = excluded.name,
    sort_order = excluded.sort_order,
    active = excluded.active,
    updated_at = excluded.updated_at;

  insert into public.products(
    id, shop_id, category_id, name, description, price_minor, image_key,
    active, sold_out, is_combo, sort_order, updated_at
  )
  select
    x.id, x."shopId", x."categoryId", x.name, x.description, x."priceMinor", x."imageKey",
    x.active, x."soldOut", x."isCombo", x."sortOrder", v_updated_at
  from jsonb_to_recordset(v_snapshot -> 'products') as x(
    id uuid, "shopId" uuid, "categoryId" uuid, name text, description text,
    "priceMinor" bigint, "imageKey" text, active boolean, "soldOut" boolean,
    "isCombo" boolean, "sortOrder" integer
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    category_id = excluded.category_id,
    name = excluded.name,
    description = excluded.description,
    price_minor = excluded.price_minor,
    image_key = excluded.image_key,
    active = excluded.active,
    sold_out = excluded.sold_out,
    is_combo = excluded.is_combo,
    sort_order = excluded.sort_order,
    updated_at = excluded.updated_at;

  insert into public.modifiers(
    id, shop_id, name, price_minor, standalone_product_id, active, sort_order, updated_at
  )
  select
    x.id, x."shopId", x.name, x."priceMinor", x."standaloneProductId",
    x.active, x."sortOrder", v_updated_at
  from jsonb_to_recordset(v_snapshot -> 'modifiers') as x(
    id uuid, "shopId" uuid, name text, "priceMinor" bigint,
    "standaloneProductId" uuid, active boolean, "sortOrder" integer
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    name = excluded.name,
    price_minor = excluded.price_minor,
    standalone_product_id = excluded.standalone_product_id,
    active = excluded.active,
    sort_order = excluded.sort_order,
    updated_at = excluded.updated_at;

  insert into public.inventory_items(
    id, shop_id, name, unit_label, tracking_mode, active, updated_at
  )
  select
    x.id, x."shopId", x.name, x."unitLabel", x."trackingMode", x.active, v_updated_at
  from jsonb_to_recordset(p_bundle_json -> 'inventoryItems') as x(
    id uuid, "shopId" uuid, name text, "unitLabel" text, "trackingMode" text, active boolean
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    name = excluded.name,
    unit_label = excluded.unit_label,
    tracking_mode = excluded.tracking_mode,
    active = excluded.active,
    updated_at = excluded.updated_at;

  insert into public.order_types(id, shop_id, name, behavior, active, sort_order, updated_at)
  select x.id, x."shopId", x.name, x.behavior, x.active, x."sortOrder", v_updated_at
  from jsonb_to_recordset(v_snapshot -> 'orderTypes') as x(
    id uuid, "shopId" uuid, name text, behavior text, active boolean, "sortOrder" integer
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    name = excluded.name,
    behavior = excluded.behavior,
    active = excluded.active,
    sort_order = excluded.sort_order,
    updated_at = excluded.updated_at;

  insert into public.payment_methods(
    id, shop_id, display_name, logic_type, requires_reconciliation, active, sort_order, updated_at
  )
  select
    x.id, x."shopId", x."displayName", x."logicType", x."requiresReconciliation",
    x.active, x."sortOrder", v_updated_at
  from jsonb_to_recordset(v_snapshot -> 'paymentMethods') as x(
    id uuid, "shopId" uuid, "displayName" text, "logicType" text,
    "requiresReconciliation" boolean, active boolean, "sortOrder" integer
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    display_name = excluded.display_name,
    logic_type = excluded.logic_type,
    requires_reconciliation = excluded.requires_reconciliation,
    active = excluded.active,
    sort_order = excluded.sort_order,
    updated_at = excluded.updated_at;

  if not exists(select 1 from public.delivery_zones where shop_id=p_shop_id) then
  insert into public.delivery_zones(id, shop_id, name, fee_minor, active, sort_order, updated_at)
  select x.id, x."shopId", x.name, x."feeMinor", x.active, x."sortOrder", v_updated_at
  from jsonb_to_recordset(v_snapshot -> 'deliveryZones') as x(
    id uuid, "shopId" uuid, name text, "feeMinor" bigint, active boolean, "sortOrder" integer
  )
  where x."shopId" = p_shop_id
  on conflict (id) do update set
    name = excluded.name,
    fee_minor = excluded.fee_minor,
    active = excluded.active,
    sort_order = excluded.sort_order,
    updated_at = excluded.updated_at;

  end if;

  delete from public.product_modifiers where shop_id = p_shop_id;
  insert into public.product_modifiers(shop_id, product_id, modifier_id, max_quantity, sort_order)
  select x."shopId", x."productId", x."modifierId", x."maxQuantity", x."sortOrder"
  from jsonb_to_recordset(v_snapshot -> 'productModifierLinks') as x(
    "shopId" uuid, "productId" uuid, "modifierId" uuid, "maxQuantity" integer, "sortOrder" integer
  )
  where x."shopId" = p_shop_id;

  delete from public.combo_beverage_options where shop_id = p_shop_id;
  insert into public.combo_beverage_options(shop_id, combo_product_id, beverage_product_id, sort_order)
  select x."shopId", x."comboProductId", x."beverageProductId", x."sortOrder"
  from jsonb_to_recordset(v_snapshot -> 'comboBeverageOptions') as x(
    "shopId" uuid, "comboProductId" uuid, "beverageProductId" uuid, "sortOrder" integer
  )
  where x."shopId" = p_shop_id;

  delete from public.recipe_lines where shop_id = p_shop_id;
  insert into public.recipe_lines(shop_id, product_id, inventory_item_id, quantity_micros)
  select x."shopId", x."productId", x."inventoryItemId", x."quantityMicros"
  from jsonb_to_recordset(v_snapshot -> 'recipeLines') as x(
    "shopId" uuid, "productId" uuid, "inventoryItemId" uuid, "quantityMicros" bigint
  )
  where x."shopId" = p_shop_id;

  insert into public.operations_configuration_snapshots(
    shop_id, version, bundle_json, published_at, published_by_auth_user_id
  ) values (p_shop_id, p_version, p_bundle_json, v_updated_at, p_published_by_auth_user_id);
end;
$$;


-- Refresh the versioned projection once without overwriting any historical bundle.
-- Existing offline placed orders remain governed by their immutable captured version.
do $$ declare v_shop uuid;v_bundle jsonb;
begin
 for v_shop in select distinct shop_id from public.operations_configuration_snapshots order by shop_id loop
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||v_shop::text,0));
  select bundle_json into v_bundle from public.operations_configuration_snapshots where shop_id=v_shop order by version desc limit 1;
  if coalesce(v_bundle#>'{snapshot,deliveryZones}','[]'::jsonb) is distinct from private.delivery_zone_snapshot_v2(v_shop)
   or v_bundle#>array['snapshot','settings','values','checkout.allowDeliveryFeeOverride']='true'::jsonb then
    perform private.publish_delivery_zone_snapshot_v2(v_shop);
  end if;
 end loop;
end $$;

-- Authenticate POS delivery fee against the trusted version captured at placement.
-- Existing online requests keep their canonical accepted quote; old historical
-- records (without a configuration version) are unaffected, never repriced.
create function private.assert_pos_delivery_fee_v2(p_shop uuid,p_envelope jsonb) returns void language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_order jsonb:=p_envelope#>'{payload,order}';v_zone jsonb;v_version integer;
begin
 if v_order->>'source' is distinct from 'POS' or v_order#>>'{fulfillment,behavior}' is distinct from 'DELIVERY' then return;end if;
 v_version:=(p_envelope#>>'{payload,configurationVersion}')::integer;
 select value into v_zone from public.operations_configuration_snapshots s
 cross join lateral jsonb_array_elements(s.bundle_json#>'{snapshot,deliveryZones}') z(value)
 where s.shop_id=p_shop and s.version=v_version and value->>'id'=v_order#>>'{fulfillment,delivery,zoneId}';
 if not found or v_zone->>'active' is distinct from 'true'
 or v_zone->>'name' is distinct from v_order#>>'{fulfillment,delivery,zoneLabel}'
 or (v_zone->>'feeMinor')::numeric is distinct from (v_order#>>'{fulfillment,delivery,configuredFeeMinor}')::numeric
 or (v_zone->>'feeMinor')::numeric is distinct from (v_order#>>'{fulfillment,delivery,finalFeeMinor}')::numeric then
  raise exception 'TUX_POS_DELIVERY_ZONE_FEE_MISMATCH';
 end if;
end $$;
revoke all on function private.assert_pos_delivery_fee_v2(uuid,jsonb) from public,anon,authenticated,service_role;
