-- One authoritative standard-unit family; immutable stored base units and historical
-- purchase snapshots are preserved. No per-item row is needed for standard units.
create or replace function private.inventory_standard_unit_v1(p_label text)
returns text language sql immutable strict set search_path=pg_catalog as $$
 select case lower(btrim(p_label))
  when 'g' then 'g' when 'gram' then 'g' when 'grams' then 'g'
  when 'kg' then 'kg' when 'kilogram' then 'kg' when 'kilograms' then 'kg'
  when 'ml' then 'ml' when 'milliliter' then 'ml' when 'milliliters' then 'ml' when 'millilitre' then 'ml' when 'millilitres' then 'ml'
  when 'l' then 'l' when 'liter' then 'l' when 'liters' then 'l' when 'litre' then 'l' when 'litres' then 'l'
  when 'piece' then 'piece' when 'pieces' then 'piece' when 'pc' then 'piece' when 'pcs' then 'piece'
  when 'half dozen' then 'half dozen' when 'half-dozen' then 'half dozen'
  when 'dozen' then 'dozen' when 'dz' then 'dozen' else null end
$$;
create or replace function private.inventory_standard_unit_factor_v1(p_base text,p_entered text)
returns bigint language plpgsql immutable strict set search_path=pg_catalog,private as $$
declare b text:=private.inventory_standard_unit_v1(p_base); u text:=private.inventory_standard_unit_v1(p_entered); bsize bigint; usize bigint; n bigint;
begin
 if btrim(p_base)='' or btrim(p_entered)='' then return null;end if;
 if coalesce(b,lower(btrim(p_base)))=coalesce(u,lower(btrim(p_entered))) then return 1000000;end if;
 if b is null or u is null then return null;end if;
 if b in ('g','kg') and u in ('g','kg') then bsize:=case b when 'kg' then 1000 else 1 end;usize:=case u when 'kg' then 1000 else 1 end;
 elsif b in ('ml','l') and u in ('ml','l') then bsize:=case b when 'l' then 1000 else 1 end;usize:=case u when 'l' then 1000 else 1 end;
 elsif b in ('piece','half dozen','dozen') and u in ('piece','half dozen','dozen') then
  bsize:=case b when 'dozen' then 12 when 'half dozen' then 6 else 1 end;usize:=case u when 'dozen' then 12 when 'half dozen' then 6 else 1 end;
 else return null;end if;
 n:=usize*1000000;
 if mod(n,bsize)<>0 then return null;end if;
 return n/bsize;
end $$;
revoke all on function private.inventory_standard_unit_v1(text),private.inventory_standard_unit_factor_v1(text,text) from public,anon,authenticated;
-- Existing exact redundant entries remain historically valid. Any conflicting
-- legacy configuration must be reviewed before deployment, never silently reinterpreted.
do $$begin
 if exists(select 1 from public.inventory_unit_conversions c join public.inventory_items i on i.id=c.inventory_item_id and i.shop_id=c.shop_id where c.active and private.inventory_standard_unit_v1(c.purchase_unit_label) is not null and c.base_micros_per_purchase_unit is distinct from private.inventory_standard_unit_factor_v1(i.unit_label,c.purchase_unit_label)) then
  raise exception 'inventory_unit_standard_conversion_reconciliation_required';
 end if;
end $$;
create or replace function private.guard_inventory_standard_unit_conversion_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare base text; factor bigint;
begin
 if new.active and private.inventory_standard_unit_v1(new.purchase_unit_label) is not null then
  select unit_label into base from public.inventory_items where id=new.inventory_item_id and shop_id=new.shop_id;
  factor:=private.inventory_standard_unit_factor_v1(base,new.purchase_unit_label);
  if factor is distinct from new.base_micros_per_purchase_unit then
   raise exception 'TUX_INVENTORY_STANDARD_CONVERSION_MISMATCH' using errcode='23514';
  end if;
 end if;
 return new;
end $$;
revoke all on function private.guard_inventory_standard_unit_conversion_v1() from public,anon,authenticated;
create trigger inventory_standard_conversion_guard before insert or update of inventory_item_id,shop_id,purchase_unit_label,base_micros_per_purchase_unit,active on public.inventory_unit_conversions for each row execute function private.guard_inventory_standard_unit_conversion_v1();
create or replace function private.resolve_inventory_unit_factor_v1(p_shop uuid,p_item uuid,p_label text)
returns bigint language plpgsql set search_path=pg_catalog,public,private as $$
declare base text; factor bigint;
begin
 select unit_label into base from public.inventory_items where id=p_item and shop_id=p_shop and active for share;
 if not found then return null;end if;
 factor:=private.inventory_standard_unit_factor_v1(base,p_label);
 if factor is not null or private.inventory_standard_unit_v1(p_label) is not null then return factor;end if;
 select base_micros_per_purchase_unit into factor from public.inventory_unit_conversions where shop_id=p_shop and inventory_item_id=p_item and active and lower(btrim(purchase_unit_label))=lower(btrim(p_label)) for share;
 return factor;
end $$;
revoke all on function private.resolve_inventory_unit_factor_v1(uuid,uuid,text) from public,anon,authenticated;

create or replace function public.create_purchase_order_v1(
  p_employee_id uuid,
  p_business_id uuid,
  p_shop_id uuid,
  p_supplier_id uuid,
  p_reference text,
  p_expected_delivery_date date,
  p_lines jsonb,
  p_command_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_business_id uuid;
  v_purchase_order_id uuid;
  v_existing_order public.purchase_orders%rowtype;
  v_replay_matches boolean;
  v_line jsonb;
  v_item_id uuid;
  v_ordered_purchase bigint;
  v_ordered_base_numeric numeric;
  v_ordered_base bigint;
  v_purchase_cost numeric(20, 6);
  v_base_cost numeric(20, 6);
  v_purchase_unit text;
  v_base_unit text;
  v_conversion bigint;
begin
  v_business_id := private.admin_purchasing_authority_v1(
    p_employee_id, p_shop_id, 'purchasing.manage'
  );
  if v_business_id is distinct from p_business_id
     or p_supplier_id is null
     or p_lines is null
     or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) = 0
     or nullif(btrim(coalesce(p_command_id, '')), '') is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_purchase_order_command');
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) order by value->>'inventoryItemId'
  loop
    begin
      v_item_id := (v_line ->> 'inventoryItemId')::uuid;
      v_ordered_purchase := (v_line ->> 'orderedPurchaseUnitsMicros')::bigint;
      v_purchase_cost := (v_line ->> 'expectedPurchaseUnitCostMinor')::numeric;
      v_purchase_unit := nullif(btrim(v_line ->> 'purchaseUnitLabel'), '');
    exception when others then
      return jsonb_build_object('ok', false, 'code', 'invalid_purchase_order_line');
    end;
    if v_ordered_purchase <= 0 or v_purchase_cost < 0 or v_purchase_unit is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_purchase_order_line');
    end if;
  end loop;

  if exists (
    select 1
    from jsonb_array_elements(p_lines) as input_line(value)
    group by (input_line.value ->> 'inventoryItemId')::uuid
    having count(*) > 1
  ) then
    return jsonb_build_object('ok', false, 'code', 'duplicate_inventory_item');
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_shop_id::text || ':' || p_command_id, 0)
  );

  select po.*
    into v_existing_order
  from public.purchase_orders po
  where po.shop_id = p_shop_id
    and po.create_command_id = p_command_id;

  if found then
    select
      v_existing_order.supplier_id = p_supplier_id
      and v_existing_order.reference is not distinct from nullif(btrim(coalesce(p_reference, '')), '')
      and v_existing_order.expected_delivery_date is not distinct from p_expected_delivery_date
      and (
        select count(*)
        from public.purchase_order_lines pol
        where pol.purchase_order_id = v_existing_order.id
      ) = jsonb_array_length(p_lines)
      and not exists (
        select 1
        from jsonb_array_elements(p_lines) as input_line(value)
        where not exists (
          select 1
          from public.purchase_order_lines pol
          where pol.purchase_order_id = v_existing_order.id
            and pol.inventory_item_id = (input_line.value ->> 'inventoryItemId')::uuid
            and lower(btrim(pol.purchase_unit_label)) =
              lower(btrim(input_line.value ->> 'purchaseUnitLabel'))
            and pol.ordered_purchase_units_micros =
              (input_line.value ->> 'orderedPurchaseUnitsMicros')::bigint
            and pol.expected_purchase_unit_cost_minor =
              (input_line.value ->> 'expectedPurchaseUnitCostMinor')::numeric
        )
      )
      and not exists (
        select 1
        from public.purchase_order_lines pol
        where pol.purchase_order_id = v_existing_order.id
          and not exists (
            select 1
            from jsonb_array_elements(p_lines) as input_line(value)
            where pol.inventory_item_id = (input_line.value ->> 'inventoryItemId')::uuid
              and lower(btrim(pol.purchase_unit_label)) =
                lower(btrim(input_line.value ->> 'purchaseUnitLabel'))
              and pol.ordered_purchase_units_micros =
                (input_line.value ->> 'orderedPurchaseUnitsMicros')::bigint
              and pol.expected_purchase_unit_cost_minor =
                (input_line.value ->> 'expectedPurchaseUnitCostMinor')::numeric
          )
      )
      into v_replay_matches;

    if not coalesce(v_replay_matches, false) then
      return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
    end if;

    return jsonb_build_object(
      'ok', true,
      'purchaseOrderId', v_existing_order.id,
      'status', v_existing_order.status,
      'version', v_existing_order.version,
      'idempotentReplay', true
    );
  end if;

  if not exists (
    select 1 from public.suppliers s
    where s.id = p_supplier_id and s.business_id = v_business_id and s.active
  ) then
    return jsonb_build_object('ok', false, 'code', 'supplier_not_found');
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) order by value->>'inventoryItemId'
  loop
    v_item_id := (v_line ->> 'inventoryItemId')::uuid;
    v_ordered_purchase := (v_line ->> 'orderedPurchaseUnitsMicros')::bigint;
    v_purchase_cost := (v_line ->> 'expectedPurchaseUnitCostMinor')::numeric;
    v_purchase_unit := nullif(btrim(v_line ->> 'purchaseUnitLabel'), '');

    select i.unit_label into v_base_unit
    from public.inventory_items i
    where i.id = v_item_id and i.shop_id = p_shop_id and i.active;
    if not found then
      return jsonb_build_object('ok', false, 'code', 'inventory_item_not_found');
    end if;

    v_conversion := private.resolve_inventory_unit_factor_v1(p_shop_id,v_item_id,v_purchase_unit);
    if v_conversion is null then
      return jsonb_build_object(
        'ok', false, 'code', 'purchase_unit_conversion_not_found',
        'inventoryItemId', v_item_id
      );
    end if;

    v_ordered_base_numeric :=
      (v_ordered_purchase::numeric * v_conversion::numeric) / 1000000::numeric;
    if v_ordered_base_numeric <= 0 or v_ordered_base_numeric <> trunc(v_ordered_base_numeric) or v_ordered_base_numeric > 9007199254740991 then
      return jsonb_build_object('ok', false, 'code', 'purchase_unit_conversion_inexact');
    end if;
  end loop;

  insert into public.purchase_orders(
    business_id, shop_id, supplier_id, reference, expected_delivery_date,
    created_by_employee_id, create_command_id
  ) values (
    v_business_id, p_shop_id, p_supplier_id,
    nullif(btrim(coalesce(p_reference, '')), ''),
    p_expected_delivery_date, p_employee_id, p_command_id
  )
  returning id into v_purchase_order_id;

  for v_line in select value from jsonb_array_elements(p_lines) order by value->>'inventoryItemId'
  loop
    v_item_id := (v_line ->> 'inventoryItemId')::uuid;
    v_ordered_purchase := (v_line ->> 'orderedPurchaseUnitsMicros')::bigint;
    v_purchase_cost := (v_line ->> 'expectedPurchaseUnitCostMinor')::numeric;
    v_purchase_unit := btrim(v_line ->> 'purchaseUnitLabel');

    select i.unit_label into v_base_unit
    from public.inventory_items i where i.id = v_item_id and i.shop_id = p_shop_id;
    v_conversion := private.resolve_inventory_unit_factor_v1(p_shop_id,v_item_id,v_purchase_unit);

    v_ordered_base :=
      ((v_ordered_purchase::numeric * v_conversion::numeric) / 1000000::numeric)::bigint;
    v_base_cost := (v_purchase_cost * 1000000::numeric) / v_conversion::numeric;

    insert into public.purchase_order_lines(
      purchase_order_id, inventory_item_id, purchase_unit_label,
      base_micros_per_purchase_unit,
      ordered_purchase_units_micros, ordered_base_micros,
      expected_purchase_unit_cost_minor, expected_unit_cost_minor
    ) values (
      v_purchase_order_id, v_item_id, v_purchase_unit,
      v_conversion,
      v_ordered_purchase, v_ordered_base,
      v_purchase_cost, v_base_cost
    );
  end loop;

  perform public.append_admin_audit_event_v1(
    v_business_id, p_shop_id, p_employee_id,
    'PURCHASING_PO_CREATED', 'PURCHASE_ORDER', v_purchase_order_id::text,
    null,
    jsonb_build_object(
      'supplierId', p_supplier_id,
      'reference', nullif(btrim(coalesce(p_reference, '')), ''),
      'expectedDeliveryDate', p_expected_delivery_date,
      'lineCount', jsonb_array_length(p_lines)
    ),
    null, null, null, '{}'::jsonb
  );

  return jsonb_build_object(
    'ok', true, 'purchaseOrderId', v_purchase_order_id,
    'status', 'DRAFT', 'version', 1, 'idempotentReplay', false
  );
end;
$$;

CREATE OR REPLACE FUNCTION public.replace_draft_purchase_order_lines_v1(
 p_employee_id uuid,p_shop_id uuid,p_purchase_order_id uuid,
 p_expected_version bigint,p_lines jsonb,p_command_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','private'
AS $$
DECLARE
 v_business uuid;v_po public.purchase_orders%rowtype;v_digest text;
 v_old public.admin_draft_po_line_commands%rowtype;
 v_line jsonb;v_item uuid;v_q bigint;v_cost numeric;v_unit text;v_base text;
 v_factor bigint;v_base_qty numeric;v_previous jsonb;v_result jsonb;
BEGIN
 v_business:=private.admin_purchasing_authority_v1(p_employee_id,p_shop_id,'purchasing.manage');
 IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 500
    OR nullif(btrim(coalesce(p_command_id,'')),'') IS NULL OR length(p_command_id)>160 THEN
   RETURN jsonb_build_object('ok',false,'code','invalid_purchase_order_lines');
 END IF;
 v_digest:=md5(jsonb_build_object('po',p_purchase_order_id,'version',p_expected_version,'lines',p_lines)::text);
 PERFORM pg_advisory_xact_lock(hashtextextended('po-draft-lines:'||p_shop_id||':'||p_command_id,0));
 SELECT * INTO v_old FROM public.admin_draft_po_line_commands
  WHERE shop_id=p_shop_id AND command_id=p_command_id;
 IF FOUND THEN
  IF v_old.request_digest<>v_digest THEN
   RETURN jsonb_build_object('ok',false,'code','idempotency_conflict');END IF;
  RETURN v_old.result||jsonb_build_object('idempotentReplay',true);
 END IF;
 SELECT * INTO v_po FROM public.purchase_orders
  WHERE id=p_purchase_order_id AND shop_id=p_shop_id FOR UPDATE;
 IF NOT FOUND OR v_po.business_id IS DISTINCT FROM v_business THEN
  RETURN jsonb_build_object('ok',false,'code','purchase_order_not_found');END IF;
 IF p_expected_version IS DISTINCT FROM v_po.version THEN
  RETURN jsonb_build_object('ok',false,'code','stale_version','currentVersion',v_po.version);END IF;
 IF v_po.status<>'DRAFT' THEN
  RETURN jsonb_build_object('ok',false,'code','purchase_order_not_draft');END IF;
 IF EXISTS(SELECT 1 FROM public.purchase_receipts WHERE purchase_order_id=v_po.id)
  OR EXISTS(SELECT 1 FROM public.purchase_order_lines
    WHERE purchase_order_id=v_po.id AND received_purchase_units_micros>0) THEN
  RETURN jsonb_build_object('ok',false,'code','purchase_order_receiving_history');END IF;
 IF NOT EXISTS(SELECT 1 FROM public.suppliers
    WHERE id=v_po.supplier_id AND business_id=v_business AND active) THEN
  RETURN jsonb_build_object('ok',false,'code','supplier_not_found');END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_lines) t(value)
    GROUP BY t.value->>'inventoryItemId' HAVING count(*)>1) THEN
  RETURN jsonb_build_object('ok',false,'code','duplicate_inventory_item');END IF;

 -- Validate all items, purchase units, quantities and conversion math before rewrite.
 FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) ORDER BY value->>'inventoryItemId' LOOP
  IF jsonb_typeof(v_line)<>'object' OR
    v_line-'inventoryItemId'-'purchaseUnitLabel'-'orderedPurchaseUnitsMicros'-'expectedPurchaseUnitCostMinor'<>'{}'::jsonb THEN
   RETURN jsonb_build_object('ok',false,'code','invalid_purchase_order_line');END IF;
  IF jsonb_typeof(v_line->'orderedPurchaseUnitsMicros') <> 'number'
      OR jsonb_typeof(v_line->'expectedPurchaseUnitCostMinor') <> 'number'
      OR (v_line->>'orderedPurchaseUnitsMicros')::numeric <>
         trunc((v_line->>'orderedPurchaseUnitsMicros')::numeric) THEN
    RETURN jsonb_build_object('ok',false,'code','invalid_purchase_order_line');
  END IF;
  v_item:=(v_line->>'inventoryItemId')::uuid;
  v_q:=(v_line->>'orderedPurchaseUnitsMicros')::bigint;
  v_cost:=(v_line->>'expectedPurchaseUnitCostMinor')::numeric;
  v_unit:=nullif(btrim(v_line->>'purchaseUnitLabel'),'');
  IF v_q<=0 OR v_cost<0 OR v_cost<>trunc(v_cost) OR v_unit IS NULL THEN
   RETURN jsonb_build_object('ok',false,'code','invalid_purchase_order_line');END IF;
  SELECT unit_label INTO v_base FROM public.inventory_items
   WHERE id=v_item AND shop_id=p_shop_id AND active FOR SHARE;
  IF NOT FOUND THEN
   RETURN jsonb_build_object('ok',false,'code','inventory_item_not_found');END IF;
  v_factor:=NULL;
  v_factor:=private.resolve_inventory_unit_factor_v1(p_shop_id,v_item,v_unit);
  IF v_factor IS NULL THEN
   RETURN jsonb_build_object('ok',false,'code','purchase_unit_conversion_not_found');END IF;
  v_base_qty:=v_q::numeric*v_factor::numeric/1000000::numeric;
  IF v_base_qty<=0 OR v_base_qty<>trunc(v_base_qty) OR v_base_qty>9007199254740991 THEN
   RETURN jsonb_build_object('ok',false,'code','purchase_unit_conversion_inexact');END IF;
 END LOOP;

 SELECT coalesce(jsonb_agg(to_jsonb(line)),'[]'::jsonb) INTO v_previous
   FROM public.purchase_order_lines line WHERE purchase_order_id=v_po.id;
 DELETE FROM public.purchase_order_lines WHERE purchase_order_id=v_po.id;
 FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) ORDER BY value->>'inventoryItemId' LOOP
  v_item:=(v_line->>'inventoryItemId')::uuid;v_q:=(v_line->>'orderedPurchaseUnitsMicros')::bigint;
  v_cost:=(v_line->>'expectedPurchaseUnitCostMinor')::numeric;v_unit:=btrim(v_line->>'purchaseUnitLabel');
  SELECT unit_label INTO v_base FROM public.inventory_items WHERE id=v_item AND shop_id=p_shop_id;
  v_factor:=private.resolve_inventory_unit_factor_v1(p_shop_id,v_item,v_unit);
  INSERT INTO public.purchase_order_lines(
    purchase_order_id,inventory_item_id,purchase_unit_label,base_micros_per_purchase_unit,
    ordered_purchase_units_micros,ordered_base_micros,expected_purchase_unit_cost_minor,expected_unit_cost_minor)
  VALUES(v_po.id,v_item,v_unit,v_factor,v_q,
    (v_q::numeric*v_factor::numeric/1000000::numeric)::bigint,v_cost,
    v_cost*1000000::numeric/v_factor::numeric);
 END LOOP;
 UPDATE public.purchase_orders SET version=version+1,updated_at=now() WHERE id=v_po.id;
 PERFORM public.append_admin_audit_event_v1(v_business,p_shop_id,p_employee_id,
  'PURCHASING_PO_DRAFT_LINES_UPDATED','PURCHASE_ORDER',v_po.id::text,
  jsonb_build_object('version',v_po.version,'lines',v_previous),
  jsonb_build_object('version',v_po.version+1,'lines',p_lines),NULL,NULL,NULL,'{}'::jsonb);
 v_result:=jsonb_build_object('ok',true,'purchaseOrderId',v_po.id,'status','DRAFT',
  'version',v_po.version+1,'idempotentReplay',false);
 INSERT INTO public.admin_draft_po_line_commands(shop_id,command_id,request_digest,result)
  VALUES(p_shop_id,p_command_id,v_digest,v_result);
 RETURN v_result;
END;$$;
REVOKE ALL ON FUNCTION public.replace_draft_purchase_order_lines_v1(
 uuid,uuid,uuid,bigint,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.replace_draft_purchase_order_lines_v1(
 uuid,uuid,uuid,bigint,jsonb,text) TO service_role;
