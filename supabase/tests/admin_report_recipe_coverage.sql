-- Disposable DB only: compare set-wise and authoritative per-order coverage.
begin;
set local session_replication_role=replica;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); p1 uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid();
 item uuid:=gen_random_uuid(); modifier uuid:=gen_random_uuid(); typ uuid:=gen_random_uuid(); cash uuid:=gen_random_uuid();
 oid uuid; lineid uuid; n integer; old_count bigint; new_count bigint; report jsonb;
begin
 insert into public.businesses(id,name) values(b,'Coverage QA');
 insert into public.shops(id,name,active) values(s,'Coverage QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(a,b,'QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,a,s);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA worker','hash',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(d,s,'OPEN','2026-03-01T10:00:00Z',w);
 insert into public.menu_categories(id,shop_id,name,sort_order) values(cat,s,'QA',1);
 insert into public.products(id,shop_id,category_id,name,price_minor,sort_order) values(p1,s,cat,'Primary',15000,1),(p2,s,cat,'Extra',0,2);
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode) values(item,s,'Item','g','RECIPE_TRACKED');
 insert into public.modifiers(id,shop_id,name,price_minor,standalone_product_id,sort_order) values(modifier,s,'Standalone',0,p2,1);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(typ,s,'Pickup','TAKE_AWAY',1);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,sort_order) values(cash,s,'Cash','CASH',1);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json)
 values(s,1,jsonb_build_object('snapshot',jsonb_build_object('recipeLines',jsonb_build_array(
  jsonb_build_object('productId',p1,'inventoryItemId',item,'quantityMicros',100),
  jsonb_build_object('productId',p2,'inventoryItemId',item,'quantityMicros',200)),
  'modifiers',jsonb_build_array(jsonb_build_object('id',modifier,'standaloneProductId',p2))))),
 (s,2,'{"snapshot":{"recipeLines":[],"modifiers":[]}}'::jsonb);
 -- 1 complete legitimate zero-cost movement; 2 missing cost; 3 absent version;
 -- 4 missing recipe; 5 combo+standalone modifier exactly covered;
 -- 6 combo+standalone with one micro-unit short; 7 known paid but no item;
 -- 8 non-recognized active deferred delivery omitted by sales facts.
 for n in 1..8 loop
  oid:=gen_random_uuid();lineid:=gen_random_uuid();
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
   operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
   items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,done_at,delivery_settlement_deferred)
  values(oid,s,d,n,'qa-'||n,'POS',case when n=8 then 'ACTIVE' else 'DONE' end,w,'QA worker',typ,'Pickup','TAKE_AWAY',15000,15000,
   '2026-03-01T12:00:00Z','2026-03-01T12:01:00Z',case when n=3 then null when n=4 then 2 else 1 end,
   case when n<>8 then '2026-03-01T12:01:00Z'::timestamptz end,n=8);
  insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,
   logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at,refund_allowed_snapshot)
  values(gen_random_uuid(),s,oid,1,cash,'Cash','CASH',15000,15000,0,'2026-03-01T12:00:00Z',true);
  if n<>7 then
   insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position)
   values(lineid,s,oid,p1,'Primary',15000,case when n in(5,6) then 2 else 1 end,1);
  end if;
  if n in (5,6) then
   insert into public.order_item_combo_beverages(id,shop_id,order_item_id,unit_index,beverage_product_id,beverage_label_snapshot)
    values(gen_random_uuid(),s,lineid,1,p2,'Extra');
   insert into public.order_item_modifiers(id,shop_id,order_item_id,modifier_id,modifier_label_snapshot,unit_price_minor,quantity,position)
    values(gen_random_uuid(),s,lineid,modifier,'Standalone',0,2,1);
  end if;
  if n in (1,2,5,6) then
   insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,idempotency_key,worker_id,order_id,unit_cost_minor,created_at)
   values(gen_random_uuid(),s,d,item,'ORDER_CONSUMPTION',case when n=5 then -1200 when n=6 then -1199 else -100 end,'qa-move-'||n,w,oid,case when n=2 then null else 0 end,'2026-03-01T12:00:00Z');
  end if;
 end loop;
 select count(*) into old_count from (select distinct o.id,o.configuration_version from private.simple_sales_facts_v1(b,s,'2026-03-01','2026-03-01') f
 join public.orders o on o.id=f.order_id and o.shop_id=s where f.paid and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)) o
 where private.order_recipe_cost_coverage_missing_v1(s,o.id,o.configuration_version);
 new_count:=private.simple_report_missing_recipe_count_v1(b,s,'2026-03-01','2026-03-01');
 if old_count<>4 or new_count<>old_count then raise exception 'coverage mismatch old % new %',old_count,new_count; end if;
 report:=public.simple_report_v1(a,s,'profit','2026-03-01','2026-03-01');
 if report->>'ok'<>'true' or report->'cogsMinor'<>'null'::jsonb or (report->>'missingCostCount')::int<>5 then
  raise exception 'Unknown/zero cost semantics changed %',report; end if;
 if private.simple_report_missing_recipe_count_v1(b,s,'2026-03-02','2026-03-02')<>0 then raise exception 'empty date range'; end if;
end $$;
rollback;
