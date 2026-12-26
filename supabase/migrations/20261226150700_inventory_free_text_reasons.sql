-- Preserve historical coded and no-reason snapshots. New text snapshots use
-- the immutable label/family columns without manufacturing catalog reason IDs.
alter table public.inventory_movements
  drop constraint inventory_movements_reason_snapshot_ck,
  add constraint inventory_movements_reason_snapshot_ck check (
    (reason_code_id is null and reason_code_key is null
      and reason_label_snapshot is null and reason_family_snapshot is null
      and reason_config_version is null)
    or
    (reason_code_id is not null and reason_code_key is not null
      and reason_label_snapshot is not null and reason_family_snapshot is not null
      and reason_config_version is not null)
    or
    (source_kind = 'ADMIN' and reason_code_id is null and reason_code_key is null
      and reason_config_version is null and reason_label_snapshot is not null
      and reason_label_snapshot = regexp_replace(reason_label_snapshot,'^[[:space:]]+|[[:space:]]+$','','g')
      and char_length(reason_label_snapshot) between 1 and 160
      and reason_family_snapshot is not null
      and ((movement_type = 'ADMIN_ADJUSTMENT' and reason_family_snapshot = 'STOCK_ADJUSTMENT')
        or (movement_type = 'WASTE' and reason_family_snapshot = 'WASTE')))
  );

-- One trusted posting implementation for both legacy and text contracts.
create or replace function private.post_inventory_admin_movement_v2(
  p_employee_id uuid,
  p_shop_id uuid,
  p_inventory_item_id uuid,
  p_quantity_delta_micros bigint,
  p_movement_type text,
  p_reason_code_id uuid,
  p_reason_text text,
  p_note text,
  p_command_id text,
  p_emergency_negative_override boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_business_id uuid;
  v_reason_key text;
  v_reason_label text;
  v_reason_family text;
  v_reason_version bigint;
  v_on_hand bigint;
  v_reserved bigint;
  v_available bigint;
  v_new_available bigint;
  v_movement_id uuid;
  v_unit_cost numeric(20, 6);
  v_reason_text text;
  v_required_family text;
  v_approval_rule public.admin_approval_rules%rowtype;
  v_approval_needed boolean := false;
  v_threshold_value numeric;
  v_approval_request_id text;
  v_approval public.admin_approval_requests%rowtype;
begin
  v_required_family := case p_movement_type when 'ADMIN_ADJUSTMENT' then 'STOCK_ADJUSTMENT' when 'WASTE' then 'WASTE' end;
  v_reason_text := regexp_replace(p_reason_text, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  -- New contract treats all whitespace-only notes as empty, including tabs.
  -- Keep the exact legacy replay normalization for coded commands.
  if p_reason_text is not null then
    p_note := regexp_replace(p_note, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  end if;
  if p_employee_id is null or p_shop_id is null or p_inventory_item_id is null
     or p_quantity_delta_micros is null or p_quantity_delta_micros = 0
     or v_required_family is null
     or (p_movement_type = 'WASTE' and p_quantity_delta_micros >= 0)
     or ((p_reason_code_id is null) = (p_reason_text is null))
     or (p_reason_code_id is null and (
       v_reason_text = '' or char_length(v_reason_text) > 160 or char_length(coalesce(p_note,'')) > 500
     ))
     or p_command_id is null or btrim(p_command_id) = '' then
    return jsonb_build_object('ok', false, 'code', case when p_movement_type = 'WASTE' then 'invalid_waste_command' else 'invalid_adjustment_command' end);
  end if;

  select a.business_id
    into v_business_id
  from private.admin_inventory_authority_v1(
    p_employee_id, p_shop_id, 'inventory.adjust'
  ) a;

  perform pg_advisory_xact_lock(
    hashtextextended(
      'tux-admin-inventory-command:' || p_shop_id::text || ':' || p_command_id,
      0
    )
  );

  -- Serialize BOTH inventory admin movement types under one command namespace.
  -- Identical retries must keep every original business field, not merely the ID.
  select m.id into v_movement_id
  from public.inventory_movements m
  where m.shop_id = p_shop_id
    and m.source_kind = 'ADMIN'
    and m.command_id = p_command_id
    and m.movement_type in ('ADMIN_ADJUSTMENT', 'WASTE')
  limit 1;
  if v_movement_id is not null then
    if exists (
      select 1 from public.inventory_movements m
      where m.id = v_movement_id
        and m.movement_type = p_movement_type
        and m.inventory_item_id = p_inventory_item_id
        and m.quantity_delta_micros = p_quantity_delta_micros
        and m.admin_employee_id = p_employee_id
        and (
          (p_reason_code_id is not null and m.reason_code_id = p_reason_code_id)
          or (p_reason_code_id is null and m.reason_code_id is null
            and m.reason_label_snapshot = v_reason_text
            and m.reason_family_snapshot = v_required_family)
        )
        and coalesce(m.note, '') = btrim(coalesce(p_note, ''))
        and m.emergency_negative_override = coalesce(p_emergency_negative_override, false)
    ) then
      return jsonb_build_object(
        'ok', true, 'idempotentReplay', true, 'movementId', v_movement_id
      );
    end if;
    return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
  end if;

  -- Retain the argument solely for exact historical replay above. A new
  -- command may not request or exercise an emergency negative override.
  if coalesce(p_emergency_negative_override, false) then
    return jsonb_build_object('ok', false, 'code', 'emergency_override_forbidden');
  end if;

  -- Free-text and waste commands cannot claim historical approval identities.
  if (p_movement_type = 'WASTE' or p_reason_code_id is null) and exists (
    select 1 from public.admin_approval_requests a
    where a.business_id=v_business_id and a.shop_id=p_shop_id
      and a.action_type='INVENTORY_ADJUST'
      and a.command_payload->>'originalCommandId'=p_command_id
  ) then
    return jsonb_build_object('ok',false,'code','inventory_approval_command_locked');
  end if;

  perform private.assert_inventory_item_shop_v1(p_shop_id, p_inventory_item_id);
  perform pg_advisory_xact_lock(
    hashtextextended(
      'tux-inventory:' || p_shop_id::text || ':' || p_inventory_item_id::text,
      0
    )
  );

  if p_reason_code_id is null then
    v_reason_label := v_reason_text;
    v_reason_family := v_required_family;
  else
    select r.reason_code_key, r.reason_label, r.reason_family, r.reason_version
      into v_reason_key, v_reason_label, v_reason_family, v_reason_version
    from private.inventory_reason_snapshot_v1(
      v_business_id, p_shop_id, p_reason_code_id, v_required_family
    ) r;
  end if;

  select b.on_hand_micros, b.reserved_micros, b.available_micros
    into v_on_hand, v_reserved, v_available
  from private.inventory_balance_v1(p_shop_id, p_inventory_item_id) b;

  v_new_available := v_on_hand + p_quantity_delta_micros - v_reserved;
  if v_new_available < 0 then
    return jsonb_build_object(
      'ok', false,
      'code', 'insufficient_stock',
      'availableMicros', v_available
    );
  end if;

  -- Shop-local rule always governs over the business-wide fallback.
  -- This guard runs in the trusted posting RPC, not merely in an Admin browser.
  if p_movement_type = 'ADMIN_ADJUSTMENT' then
    select * into v_approval_rule
    from public.admin_approval_rules r
    where r.business_id = v_business_id
      and r.action_type = 'INVENTORY_ADJUST'
      and r.active
      and (r.shop_id is null or r.shop_id = p_shop_id)
    order by (r.shop_id = p_shop_id) desc nulls last, r.id
    limit 1;
    if found then
      if jsonb_typeof(v_approval_rule.threshold_context) <> 'object'
         or exists (
            select 1 from jsonb_object_keys(v_approval_rule.threshold_context) k
            where k <> 'minimumQuantityImpact'
         ) then
        return jsonb_build_object('ok',false,'code','approval_threshold_context_invalid');
      end if;
      if v_approval_rule.threshold_context ? 'minimumQuantityImpact' then
        if jsonb_typeof(v_approval_rule.threshold_context->'minimumQuantityImpact') <> 'number' then
          return jsonb_build_object('ok',false,'code','approval_threshold_context_invalid');
        end if;
        begin
          v_threshold_value := (v_approval_rule.threshold_context->>'minimumQuantityImpact')::numeric;
        exception when others then
          return jsonb_build_object('ok',false,'code','approval_threshold_context_invalid');
        end;
        if v_threshold_value <= 0 or v_threshold_value <> trunc(v_threshold_value) then
          return jsonb_build_object('ok',false,'code','approval_threshold_context_invalid');
        end if;
        v_approval_needed := abs(p_quantity_delta_micros::numeric) >= v_threshold_value * 1000000;
      else
        v_approval_needed := true;
      end if;
    end if;
    if v_approval_needed then
      if p_reason_code_id is null then
        return jsonb_build_object('ok',false,'code','inventory_approval_required');
      end if;
      v_approval_request_id := nullif(current_setting('tux.inventory_approval_request_id',true),'');
      if v_approval_request_id is null then
        return jsonb_build_object('ok',false,'code','inventory_approval_required');
      end if;
      select * into v_approval
      from public.admin_approval_requests a
      where a.id = v_approval_request_id::uuid
        and a.business_id = v_business_id
        and a.shop_id = p_shop_id
        and a.action_type = 'INVENTORY_ADJUST'
        and a.status = 'EXECUTING'
        and a.requester_employee_id = p_employee_id
        and a.command_payload->>'originalCommandId' = p_command_id
        and (a.command_payload->>'inventoryItemId')::uuid = p_inventory_item_id
        and (a.command_payload->>'quantityDeltaMicros')::bigint = p_quantity_delta_micros
        and (a.command_payload->>'reasonCodeId')::uuid = p_reason_code_id
        and coalesce(a.command_payload->>'note','') = coalesce(p_note,'')
        and (a.command_payload->>'emergencyNegativeOverride')::boolean =
          coalesce(p_emergency_negative_override,false)
      for share;
      if not found or
         v_approval.requires_second_person and
         v_approval.approver_employee_id = p_employee_id then
        return jsonb_build_object('ok',false,'code','inventory_approval_execution_forbidden');
      end if;
    end if;

    -- A pending/decided adjustment cannot be posted directly by replaying
    -- its original command after an administrator changes the approval rule.
    -- This also prevents an alternate requester from taking the command ID.
    if nullif(current_setting('tux.inventory_approval_request_id',true),'') is null
       and exists (
         select 1 from public.admin_approval_requests a
         where a.business_id=v_business_id and a.shop_id=p_shop_id
           and a.action_type='INVENTORY_ADJUST'
           and a.command_payload->>'originalCommandId'=p_command_id
       ) then
      return jsonb_build_object('ok',false,'code','inventory_approval_command_locked');
    end if;

  end if;

  if p_movement_type = 'WASTE' then
    select coalesce(c.weighted_unit_cost_minor, 0) into v_unit_cost
    from public.inventory_cost_state c
    where c.shop_id = p_shop_id and c.inventory_item_id = p_inventory_item_id;
    v_unit_cost := coalesce(v_unit_cost, 0);
  end if;

  v_movement_id := gen_random_uuid();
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
    admin_employee_id,
    source_kind,
    command_id,
    unit_cost_minor,
    reason_code_id,
    reason_code_key,
    reason_label_snapshot,
    reason_family_snapshot,
    reason_config_version,
    note,
    emergency_negative_override,
    created_at
  ) values (
    v_movement_id,
    p_shop_id,
    null,
    p_inventory_item_id,
    p_movement_type,
    p_quantity_delta_micros,
    0,
    null,
    null,
    null,
    (case when p_movement_type = 'WASTE' then 'inventory-waste:' else 'admin-adjustment:' end) || p_command_id,
    p_employee_id,
    'ADMIN',
    p_command_id,
    v_unit_cost,
    p_reason_code_id,
    v_reason_key,
    v_reason_label,
    v_reason_family,
    v_reason_version,
    nullif(btrim(coalesce(p_note, '')), ''),
    false,
    now()
  );

  return jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'movementId', v_movement_id,
    'onHandMicros', v_on_hand + p_quantity_delta_micros,
    'reservedMicros', v_reserved,
    'availableMicros', v_new_available
  );
end;
$$;


revoke all on function private.post_inventory_admin_movement_v2(uuid,uuid,uuid,bigint,text,uuid,text,text,text,boolean) from public, anon, authenticated, service_role;

create or replace function public.post_inventory_adjustment_v1(
  p_employee_id uuid, p_shop_id uuid, p_inventory_item_id uuid,
  p_quantity_delta_micros bigint, p_reason_code_id uuid, p_note text,
  p_command_id text, p_emergency_negative_override boolean default false
) returns jsonb
language sql security definer
set search_path = pg_catalog, public, private
as $$
  select private.post_inventory_admin_movement_v2(
    p_employee_id, p_shop_id, p_inventory_item_id, p_quantity_delta_micros,
    'ADMIN_ADJUSTMENT', p_reason_code_id, null, p_note, p_command_id, p_emergency_negative_override
  );
$$;

revoke all on function public.post_inventory_adjustment_v1(uuid,uuid,uuid,bigint,uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.post_inventory_adjustment_v1(uuid,uuid,uuid,bigint,uuid,text,text,boolean) to service_role;

create or replace function public.post_inventory_adjustment_v2(
  p_employee_id uuid, p_shop_id uuid, p_inventory_item_id uuid,
  p_quantity_delta_micros bigint, p_reason_text text, p_note text,
  p_command_id text, p_emergency_negative_override boolean default false
) returns jsonb
language sql security definer
set search_path = pg_catalog, public, private
as $$
  select private.post_inventory_admin_movement_v2(
    p_employee_id, p_shop_id, p_inventory_item_id, p_quantity_delta_micros,
    'ADMIN_ADJUSTMENT', null, p_reason_text, p_note, p_command_id, p_emergency_negative_override
  );
$$;

revoke all on function public.post_inventory_adjustment_v2(uuid,uuid,uuid,bigint,text,text,text,boolean) from public, anon, authenticated;
grant execute on function public.post_inventory_adjustment_v2(uuid,uuid,uuid,bigint,text,text,text,boolean) to service_role;

create or replace function public.post_inventory_waste_v1(
  p_employee_id uuid, p_shop_id uuid, p_inventory_item_id uuid,
  p_quantity_micros bigint, p_reason_code_id uuid, p_note text,
  p_command_id text, p_emergency_negative_override boolean default false
) returns jsonb
language sql security definer
set search_path = pg_catalog, public, private
as $$
  select private.post_inventory_admin_movement_v2(
    p_employee_id, p_shop_id, p_inventory_item_id, case when p_quantity_micros > 0 then -p_quantity_micros else null end,
    'WASTE', p_reason_code_id, null, p_note, p_command_id, p_emergency_negative_override
  );
$$;

revoke all on function public.post_inventory_waste_v1(uuid,uuid,uuid,bigint,uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.post_inventory_waste_v1(uuid,uuid,uuid,bigint,uuid,text,text,boolean) to service_role;

create or replace function public.post_inventory_waste_v2(
  p_employee_id uuid, p_shop_id uuid, p_inventory_item_id uuid,
  p_quantity_micros bigint, p_reason_text text, p_note text,
  p_command_id text, p_emergency_negative_override boolean default false
) returns jsonb
language sql security definer
set search_path = pg_catalog, public, private
as $$
  select private.post_inventory_admin_movement_v2(
    p_employee_id, p_shop_id, p_inventory_item_id, case when p_quantity_micros > 0 then -p_quantity_micros else null end,
    'WASTE', null, p_reason_text, p_note, p_command_id, p_emergency_negative_override
  );
$$;

revoke all on function public.post_inventory_waste_v2(uuid,uuid,uuid,bigint,text,text,text,boolean) from public, anon, authenticated;
grant execute on function public.post_inventory_waste_v2(uuid,uuid,uuid,bigint,text,text,text,boolean) to service_role;
