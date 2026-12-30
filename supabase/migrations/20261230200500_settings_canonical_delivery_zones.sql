-- Preserve canonical mapped/custom delivery zones on all new settings/catalog publications.
-- Existing immutable version rows are never updated. Maintain the existing private ACLs.
create or replace function private.build_effective_shop_settings_payload_v1(
  p_business_id uuid,
  p_shop_id uuid,
  p_settings_version bigint
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_business_values jsonb;
  v_shop_values jsonb;
  v_values jsonb;
  v_shop_identity jsonb;
  v_weekly jsonb;
  v_special jsonb;
  v_zone_rules jsonb;
  v_order_types jsonb;
  v_payment_methods jsonb;
  v_delivery_zones jsonb;
  v_reason_codes jsonb;
begin
  select coalesce(jsonb_object_agg(x.setting_key, x.value_json order by x.setting_key), '{}'::jsonb)
    into v_business_values
  from public.business_setting_defaults x
  where x.business_id = p_business_id;

  select coalesce(jsonb_object_agg(x.setting_key, x.value_json order by x.setting_key), '{}'::jsonb)
    into v_shop_values
  from public.shop_setting_overrides x
  where x.business_id = p_business_id and x.shop_id = p_shop_id;

  v_values := coalesce(v_business_values, '{}'::jsonb) || coalesce(v_shop_values, '{}'::jsonb);

  select jsonb_build_object(
      'shopId', s.id,
      'displayName', s.name,
      'address', s.address_text,
      'phone', s.contact_phone,
      'latitude', s.latitude,
      'longitude', s.longitude,
      'timezone', s.timezone,
      'lifecycleState', s.lifecycle_state,
      'temporaryClosed', s.temporary_closed,
      'onlineOrdersPaused', s.online_orders_paused
    )
    into v_shop_identity
  from public.shops s
  where s.id = p_shop_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id,
      'serviceKind', h.service_kind,
      'dayOfWeek', h.day_of_week,
      'timezone', h.timezone,
      'opensLocal', h.opens_local,
      'closesLocal', h.closes_local,
      'active', h.active
    ) order by h.service_kind, h.day_of_week, h.opens_local, h.id), '[]'::jsonb)
    into v_weekly
  from public.shop_weekly_hours h
  where h.business_id = p_business_id and h.shop_id = p_shop_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id,
      'serviceDate', h.service_date,
      'serviceKind', h.service_kind,
      'timezone', h.timezone,
      'closed', h.closed,
      'opensLocal', h.opens_local,
      'closesLocal', h.closes_local,
      'note', h.note
    ) order by h.service_date, h.service_kind, h.id), '[]'::jsonb)
    into v_special
  from public.shop_special_hours h
  where h.business_id = p_business_id and h.shop_id = p_shop_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'paymentMethodId', r.payment_method_id,
      'deliveryZoneId', r.delivery_zone_id,
      'allowed', r.allowed
    ) order by r.delivery_zone_id, r.payment_method_id), '[]'::jsonb)
    into v_zone_rules
  from public.payment_method_zone_rules r
  where r.business_id = p_business_id and r.shop_id = p_shop_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id,
      'shopId', o.shop_id,
      'name', o.name,
      'behavior', o.behavior,
      'active', o.active,
      'sortOrder', o.sort_order
    ) order by o.sort_order, o.id), '[]'::jsonb)
    into v_order_types
  from public.order_types o
  where o.shop_id = p_shop_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'shopId', p.shop_id,
      'displayName', p.display_name,
      'logicType', p.logic_type,
      'requiresReconciliation', p.requires_reconciliation,
      'active', p.active,
      'sortOrder', p.sort_order,
      'channel', p.channel,
      'requiresReference', p.requires_reference,
      'manualConfirmationRequired', p.manual_confirmation_required,
      'refundAllowed', p.refund_allowed,
      'integrationReference', p.integration_reference
    ) order by p.sort_order, p.id), '[]'::jsonb)
    into v_payment_methods
  from public.payment_methods p
  where p.shop_id = p_shop_id;

  -- Delivery zones have their own canonical live authority; do not rebuild a legacy shape.
  v_delivery_zones := private.delivery_zone_snapshot_v2(p_shop_id);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', q.id,
      'key', q.reason_key,
      'family', q.family,
      'label', q.label,
      'active', q.active,
      'version', q.version,
      'scope', case when q.shop_id is null then 'BUSINESS' else 'SHOP' end
    ) order by q.family, q.reason_key), '[]'::jsonb)
    into v_reason_codes
  from (
    select distinct on (r.family, r.reason_key)
      r.id, r.shop_id, r.reason_key, r.family, r.label, r.active, r.version
    from public.admin_reason_codes r
    where r.business_id = p_business_id
      and (r.shop_id is null or r.shop_id = p_shop_id)
    order by r.family, r.reason_key, (r.shop_id is not null) desc, r.version desc, r.id
  ) q;

  return jsonb_build_object(
    'settings', jsonb_build_object(
      'version', p_settings_version,
      'values', v_values,
      'shopIdentity', coalesce(v_shop_identity, '{}'::jsonb),
      'weeklyHours', v_weekly,
      'specialHours', v_special,
      'paymentMethodZoneRules', v_zone_rules
    ),
    'orderTypes', v_order_types,
    'paymentMethods', v_payment_methods,
    'deliveryZones', v_delivery_zones,
    'reasonCodes', v_reason_codes
  );
end;
$$;
revoke all on function private.build_effective_shop_settings_payload_v1(uuid, uuid, bigint)
  from public, anon, authenticated;

create or replace function private.merge_admin_settings_bundle_v1(
  p_base_bundle jsonb,
  p_settings_payload jsonb
)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, public
as $$
declare
  v_result jsonb := p_base_bundle;
begin
  if p_settings_payload is null then
    return v_result;
  end if;
  v_result := jsonb_set(v_result, '{snapshot,settings}', p_settings_payload -> 'settings', true);
  v_result := jsonb_set(v_result, '{snapshot,orderTypes}', p_settings_payload -> 'orderTypes', true);
  v_result := jsonb_set(v_result, '{snapshot,paymentMethods}', p_settings_payload -> 'paymentMethods', true);
  -- The core builder already reads canonical live delivery zones. Historical
  -- settings snapshots must never override that independently published data.
  v_result := jsonb_set(v_result, '{snapshot,reasonCodes}', p_settings_payload -> 'reasonCodes', true);
  return v_result;
end;
$$;
revoke all on function private.merge_admin_settings_bundle_v1(jsonb, jsonb)
  from public, anon, authenticated;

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
      'deliveryZones', private.delivery_zone_snapshot_v2(p_shop_id)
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

-- Legacy scheduled publications or narrow restaurant/finance saves may carry forward
-- historical settings_json; canonicalize new immutable settings rows as defense in depth.
-- The corresponding Operations snapshot is independently protected by its existing trigger.
create function private.canonical_settings_delivery_zone_snapshot_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_zones jsonb;
begin
  v_zones := private.delivery_zone_snapshot_v2(new.shop_id);
  new.settings_json := jsonb_set(new.settings_json,'{deliveryZones}',v_zones,true);
  new.bundle_json := jsonb_set(new.bundle_json,'{snapshot,deliveryZones}',v_zones,true);
  return new;
end $$;
revoke all on function private.canonical_settings_delivery_zone_snapshot_v1() from public,anon,authenticated,service_role;
create trigger canonical_settings_delivery_zone_snapshot_v1
before insert on public.shop_settings_versions
for each row execute function private.canonical_settings_delivery_zone_snapshot_v1();
