-- Disposable PostgreSQL verification. The transaction is rolled back.
begin;
do $$
declare
  b uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  e uuid := gen_random_uuid();
  item uuid;
  reason_adjust uuid := gen_random_uuid();
  reason_waste uuid := gen_random_uuid();
  r jsonb;
  m public.inventory_movements%rowtype;
begin
  insert into public.businesses(id,name) values(b,'Free text QA');
  insert into public.shops(id,name,active) values(s,'Free text QA',true);
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);

  r := public.manage_inventory_definition_v1(e,s,'item.create',null,null,
    '{"name":"Sauce","unitLabel":"kg","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":500000}'::jsonb,'qa-free-reason-item');
  if r->>'ok' is distinct from 'true' then raise exception 'create item: %',r; end if;
  item := (r->>'entityId')::uuid;

  -- No configured reason rows are needed for either movement.
  r := public.post_inventory_adjustment_v2(e,s,item,2000000,E'\t Counted stock \n','Separate note','qa-free-adjust',false);
  if r->>'ok' is distinct from 'true' or r->>'onHandMicros' is distinct from '2000000' then raise exception 'adjust: %',r; end if;
  select * into m from public.inventory_movements where id=(r->>'movementId')::uuid;
  if m.reason_code_id is not null or m.reason_code_key is not null or m.reason_config_version is not null
     or m.reason_label_snapshot is distinct from 'Counted stock'
     or m.reason_family_snapshot is distinct from 'STOCK_ADJUSTMENT'
     or m.note is distinct from 'Separate note'
  then raise exception 'adjust reason snapshot lost'; end if;
  r := public.post_inventory_adjustment_v2(e,s,item,2000000,'Counted stock','Separate note','qa-free-adjust',false);
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'exact retry: %',r; end if;
  begin
    perform public.post_inventory_adjustment_v2(gen_random_uuid(),s,item,2000000,'Counted stock','Separate note','qa-free-adjust',false);
    raise exception 'unauthorized replay accepted';
  exception when others then
    if SQLERRM <> 'TUX_ADMIN_INVENTORY_PERMISSION_REQUIRED' then raise; end if;
  end;
  r := public.post_inventory_adjustment_v2(e,s,item,2000000,'New reason','Separate note','qa-free-adjust',false);
  if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'changed reason accepted: %',r; end if;
  r := public.post_inventory_adjustment_v2(e,s,item,2000000,'Counted stock','Changed note','qa-free-adjust',false);
  if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'changed note accepted: %',r; end if;
  r := public.post_inventory_waste_v2(e,s,item,2000000,'Counted stock','Separate note','qa-free-adjust',false);
  if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'cross-type command accepted: %',r; end if;

  r := public.post_inventory_waste_v2(e,s,item,500000,'Spilled sauce',null,'qa-free-waste',false);
  if r->>'ok' is distinct from 'true' or r->>'onHandMicros' is distinct from '1500000' then raise exception 'waste: %',r; end if;
  select * into m from public.inventory_movements where id=(r->>'movementId')::uuid;
  if exists(select 1 from public.inventory_cost_state where shop_id=s and inventory_item_id=item) then raise exception 'fixture must have no known cost'; end if;
  if m.reason_code_id is not null or m.reason_label_snapshot is distinct from 'Spilled sauce'
     or m.reason_family_snapshot is distinct from 'WASTE' or m.note is not null
     or m.unit_cost_minor is not null then raise exception 'waste snapshot lost or fabricated a zero cost'; end if;
  r := public.post_inventory_waste_v2(e,s,item,500000,'Spilled sauce',null,'qa-free-waste',false);
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'waste exact retry: %',r; end if;

  if not exists (
    select 1 from public.read_admin_inventory_movement_history_v1(e,s,item,10) h
    where h.reason_label_snapshot='Counted stock'
  ) or not exists (
    select 1 from public.read_admin_inventory_movement_history_v1(e,s,item,10) h
    where h.reason_label_snapshot='Spilled sauce'
  ) then raise exception 'movement history does not expose typed reason'; end if;

  r := public.post_inventory_adjustment_v2(e,s,item,1,E'\t \n',null,'qa-free-empty',false);
  if r->>'code' is distinct from 'invalid_adjustment_command' then raise exception 'blank accepted: %',r; end if;
  r := public.post_inventory_waste_v2(e,s,item,1,repeat('a',161),null,'qa-free-too-long',false);
  if r->>'code' is distinct from 'invalid_waste_command' then raise exception 'too-long accepted: %',r; end if;
  r := public.post_inventory_waste_v2(e,s,item,2000000,'Spoiled',null,'qa-free-overdraw',false);
  if r->>'code' is distinct from 'insufficient_stock' then raise exception 'overdraw accepted: %',r; end if;
  r := public.post_inventory_waste_v2(e,s,item,2000000,'Spoiled',null,'qa-free-override-no-note',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'override without note accepted: %',r; end if;
  r := public.post_inventory_waste_v2(e,s,item,2000000,'Spoiled',E'\t \n','qa-free-override-blank-note',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'override with whitespace note accepted: %',r; end if;
  -- Even an owner with a valid note cannot authorize negative stock or request an override.
  r := public.post_inventory_waste_v2(e,s,item,2000000,'Spoiled','Owner note','qa-free-override-owner',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'owner override accepted: %',r; end if;
  r := public.post_inventory_adjustment_v2(e,s,item,-2000000,'Count correction','Owner note','qa-free-adjust-override',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'owner adjustment override accepted: %',r; end if;
  r := public.post_inventory_adjustment_v2(e,s,item,1,'Positive adjustment','Owner note','qa-free-sufficient-override',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'unused override accepted: %',r; end if;
  if (select count(*) from public.inventory_movements where shop_id=s) <> 2 then raise exception 'failed/retry commands inserted records'; end if;

  -- Old clients still retain immutable catalog reason IDs; a text request cannot
  -- masquerade as an old coded command with the same human-readable label.
  insert into public.admin_reason_codes(id,business_id,shop_id,reason_key,family,label,updated_by_employee_id)
    values(reason_adjust,b,s,'qa_count','STOCK_ADJUSTMENT','QA count',e),
          (reason_waste,b,s,'qa_waste','WASTE','QA waste',e);
  r := public.post_inventory_adjustment_v1(e,s,item,500000,reason_adjust,null,'qa-legacy-adjust',false);
  if r->>'ok' is distinct from 'true' then raise exception 'legacy adjustment: %',r; end if;
  select * into m from public.inventory_movements where id=(r->>'movementId')::uuid;
  if m.reason_code_id is distinct from reason_adjust or m.reason_label_snapshot is distinct from 'QA count' or m.reason_config_version is null then raise exception 'legacy snapshot lost'; end if;
  r := public.post_inventory_adjustment_v2(e,s,item,500000,'QA count',null,'qa-legacy-adjust',false);
  if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'cross-contract replay accepted: %',r; end if;
  r := public.post_inventory_adjustment_v1(e,s,item,500000,reason_adjust,null,'qa-legacy-adjust',false);
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'legacy replay failed: %',r; end if;
  r := public.post_inventory_waste_v1(e,s,item,500000,reason_waste,null,'qa-legacy-waste',false);
  if r->>'ok' is distinct from 'true' then raise exception 'legacy waste: %',r; end if;

  r := public.post_inventory_adjustment_v1(e,s,item,-2000000,reason_adjust,'Owner note','qa-legacy-negative',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'legacy adjustment bypass: %',r; end if;
  r := public.post_inventory_waste_v1(e,s,item,2000000,reason_waste,'Owner note','qa-legacy-negative-waste',true);
  if r->>'code' is distinct from 'emergency_override_forbidden' then raise exception 'legacy waste bypass: %',r; end if;
  r := public.post_inventory_waste_v2(e,s,item,1500000,'All remaining stock spoiled',null,'qa-free-zero',false);
  if r->>'ok' is distinct from 'true' or r->>'availableMicros' is distinct from '0' then raise exception 'exact zero blocked: %',r; end if;
  r := public.post_inventory_adjustment_v2(e,s,item,-1,'Count correction',null,'qa-free-below-zero',false);
  if r->>'code' is distinct from 'insufficient_stock' then raise exception 'stock below zero accepted: %',r; end if;

  if has_function_privilege('anon','public.post_inventory_adjustment_v2(uuid,uuid,uuid,bigint,text,text,text,boolean)','EXECUTE')
    or has_function_privilege('authenticated','public.post_inventory_waste_v2(uuid,uuid,uuid,bigint,text,text,text,boolean)','EXECUTE')
    or not has_function_privilege('service_role','public.post_inventory_adjustment_v2(uuid,uuid,uuid,bigint,text,text,text,boolean)','EXECUTE')
    or not has_function_privilege('service_role','public.post_inventory_waste_v2(uuid,uuid,uuid,bigint,text,text,text,boolean)','EXECUTE')
    or has_function_privilege('service_role','private.post_inventory_admin_movement_v2(uuid,uuid,uuid,bigint,text,uuid,text,text,text,boolean)','EXECUTE')
  then raise exception 'incorrect RPC grants'; end if;
end;
$$;
rollback;
