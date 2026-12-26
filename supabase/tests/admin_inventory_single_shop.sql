-- Disposable PostgreSQL verification only; all test data rolled back.
begin;
do $$
declare
  b uuid := '31000000-0000-4000-8000-000000000001';
  s uuid := '32000000-0000-4000-8000-000000000001';
  e uuid := '33000000-0000-4000-8000-000000000001';
  ingredient uuid;
  supplier uuid;
  po uuid;
  line_id uuid;
  r jsonb;
  purchase_lines jsonb;
  receipt_lines jsonb;
  post_balance bigint;
  avg_cost numeric;
  reason_adjust uuid := '34000000-0000-4000-8000-000000000001';
  reason_waste uuid := gen_random_uuid();
  count_id uuid; count_lines jsonb;
  category uuid := gen_random_uuid();
  product_id uuid := gen_random_uuid();
  worker uuid := gen_random_uuid();
  day_id uuid := gen_random_uuid();
  wrong_day_id uuid := gen_random_uuid();
  order_type uuid := gen_random_uuid();
  sale uuid := gen_random_uuid();
  draft jsonb; product jsonb; requirements jsonb; config jsonb;
begin
  insert into public.businesses(id,name) values(b,'Inventory QA');
  insert into public.shops(id,name,active) values(s,'Inventory QA',true);
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
  r := public.manage_inventory_definition_v1(e,s,'item.create',null,null,
    '{"name":"Garlic Sauce","unitLabel":"g","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":500000000}'::jsonb,'qa-ingredient');
  if r->>'ok' is distinct from 'true' then raise exception 'create ingredient: %',r; end if;
  ingredient := (r->>'entityId')::uuid;
  r := public.manage_inventory_definition_v1(e,s,'item.create',null,null,
    '{"name":"Garlic Sauce","unitLabel":"g","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":500000000}'::jsonb,'qa-ingredient');
  if r->>'idempotentReplay' is distinct from 'true' or (r->>'entityId')::uuid is distinct from ingredient then raise exception 'create replay: %',r; end if;
  r := public.manage_inventory_definition_v1(e,s,'item.create',null,null,
    '{"name":" garlic sauce ","unitLabel":"g","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":500000000}'::jsonb,'qa-duplicate');
  if r->>'code' is distinct from 'inventory_name_conflict' then raise exception 'casefold duplicate accepted: %',r; end if;
  r := public.manage_inventory_definition_v1(e,s,'conversion.create',null,null,
    jsonb_build_object('inventoryItemId',ingredient,'purchaseUnitLabel','Bottle','baseMicrosPerPurchaseUnit',1000000000),'qa-bottle');
  if r->>'ok' is distinct from 'true' then raise exception 'create conversion: %',r; end if;
  r := public.create_supplier_v1(e,b,s,'QA Supplier',null,null,null,'qa-supplier');
  if r->>'ok' is distinct from 'true' then raise exception 'supplier: %',r; end if;
  supplier := (r->>'supplierId')::uuid;
  purchase_lines := jsonb_build_array(jsonb_build_object('inventoryItemId',ingredient,'purchaseUnitLabel','Bottle','orderedPurchaseUnitsMicros',3000000,'expectedPurchaseUnitCostMinor',10000));
  r:=public.create_purchase_order_v1(e,b,s,supplier,'QA-PO',null,purchase_lines,'qa-po');
  if r->>'ok' is distinct from 'true' then raise exception 'create purchase: %',r; end if;
  po := (r->>'purchaseOrderId')::uuid;
  select id into line_id from public.purchase_order_lines where purchase_order_id=po and inventory_item_id=ingredient;
  if line_id is null or (select ordered_base_micros from public.purchase_order_lines where id=line_id)<>3000000000 then raise exception 'wrong canonical quantity conversion'; end if;
  select on_hand_micros into post_balance from private.inventory_balance_v1(s,ingredient);
  if coalesce(post_balance,0)<>0 then raise exception 'unreceived purchase modified stock'; end if;
  r:=public.order_purchase_order_v1(e,s,po,1,'qa-order');
  if r->>'ok' is distinct from 'true' then raise exception 'mark ordered: %',r; end if;
  receipt_lines := jsonb_build_array(jsonb_build_object('lineId',line_id,'receivedPurchaseUnitsMicros',3000000,'purchaseUnitCostMinor',10000));
  r:=public.receive_purchase_order_v1(e,s,po,'qa-receive','QA',receipt_lines);
  if r->>'ok' is distinct from 'true' then raise exception 'receive: %',r; end if;
  select on_hand_micros into post_balance from private.inventory_balance_v1(s,ingredient);
  if post_balance is distinct from 3000000000::bigint then raise exception 'wrong received stock: %',post_balance; end if;
  select weighted_unit_cost_minor into avg_cost from public.inventory_cost_state where shop_id=s and inventory_item_id=ingredient;
  if avg_cost is distinct from 10::numeric then raise exception 'wrong weighted cost: % minor units',avg_cost; end if;
  r:=public.receive_purchase_order_v1(e,s,po,'qa-receive','QA',receipt_lines);
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'duplicate receipt replay: %',r; end if;
  select on_hand_micros into post_balance from private.inventory_balance_v1(s,ingredient);
  if post_balance is distinct from 3000000000::bigint then raise exception 'receipt duplicated stock'; end if;
  -- The directly published recipe and Operations configuration refer to the
  -- same ingredient ID created from Purchasing. Use the actual ledger RPCs.
  insert into public.menu_categories(id,shop_id,slug,name,sort_order,active)
    values(category,s,'burgers','QA burgers',0,true);
  insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
    values(product_id,s,category,'qa-burger','QA burger',10000,'TUX',true,false,false,0,false);
  draft:=public.create_catalog_draft_v1(e,s,0,'QA snapshot');
  product:=(select value from jsonb_array_elements(draft->'bundleJson'->'snapshot'->'products') where value->>'id'=product_id::text);
  r:=public.publish_admin_catalog_change_v1(e,s,0,gen_random_uuid(),
    jsonb_build_object('kind','product','create',false,'product',product,'advanced',jsonb_build_object(
      'modifierLinks','[]'::jsonb,'recipeLines',jsonb_build_array(jsonb_build_object('shopId',s,'productId',product_id,'inventoryItemId',ingredient,'quantityMicros',30000000)),
      'comboBeverageOptions','[]'::jsonb)));
  if r->>'ok' is distinct from 'true' then raise exception 'canonical recipe publish: %',r; end if;
  select bundle_json into config from public.operations_configuration_snapshots where shop_id=s and version=(r->>'operationsConfigurationVersion')::int;
  select jsonb_agg(jsonb_build_object('inventoryItemId',q->>'inventoryItemId','quantityMicros',(q->>'quantityMicros')::bigint))
    into requirements from jsonb_array_elements(config#>'{snapshot,recipeLines}') q where q->>'productId'=product_id::text;
  if requirements is distinct from jsonb_build_array(jsonb_build_object('inventoryItemId',ingredient::text,'quantityMicros',30000000)) then raise exception 'Operations recipe mismatch: %',requirements; end if;
  insert into public.workers(id,shop_id,display_name,pin_hash,active) values(worker,s,'QA cashier','qa-only-fake',true);
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(day_id,s,'OPEN',now(),worker);
  insert into public.order_types(id,shop_id,name,behavior,sort_order) values(order_type,s,'Take away','TAKE_AWAY',0);
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
    order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at)
    values(sale,s,day_id,1,'qa-sale','POS','ACTIVE',worker,'QA cashier',order_type,'Take away','TAKE_AWAY',10000,10000,now(),now());
  -- Same shop is insufficient: never attribute an order reservation to a different Business Day.
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,ended_at,ended_by_worker_id)
    values(wrong_day_id,s,'CLOSED',now()-interval '2 days',worker,now()-interval '1 day',worker);
  begin
    update public.orders set business_day_id=wrong_day_id where id=sale;
    raise exception 'order placement moved to a different Business Day';
  exception when check_violation then null;
  end;
  begin
    insert into public.order_status_events(id,shop_id,business_day_id,order_id,event_type,worker_id,idempotency_key,created_at)
      values(gen_random_uuid(),s,wrong_day_id,sale,'PLACED',worker,'qa-wrong-status-day',now());
    raise exception 'order status event accepted a different Business Day';
  exception when check_violation then null;
  end;
  r:=public.reserve_inventory_for_order_v1(s,sale,wrong_day_id,worker,requirements,'qa-wrong-business-day');
  if r->>'code' is distinct from 'reservation_business_day_mismatch' then raise exception 'wrong order day accepted: %',r; end if;
  r:=public.reserve_inventory_for_order_v1(s,sale,null,worker,requirements,'qa-null-business-day');
  if r->>'code' is distinct from 'reservation_business_day_mismatch' then raise exception 'null order day accepted: %',r; end if;
  r:=public.reserve_inventory_for_order_v1(s,sale,day_id,worker,requirements||requirements,'qa-duplicate-reservation-lines');
  if r->>'code' is distinct from 'invalid_reservation_line' then raise exception 'duplicate ingredient lines not rejected safely: %',r; end if;
  if exists(select 1 from public.inventory_reservations where order_id=sale) then raise exception 'rejected reservation left partial rows'; end if;
  begin
    insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,worker_id,order_id,idempotency_key,created_at)
      values(gen_random_uuid(),s,wrong_day_id,ingredient,'ORDER_RESERVATION',0,1000000,worker,sale,'qa-wrong-ledger-day',now());
    raise exception 'wrong business day direct ledger insert accepted';
  exception when check_violation then null;
  end;
  if exists(select 1 from public.inventory_movements where order_id=sale) then raise exception 'rejected reservation left partial ledger'; end if;
  -- Available, not on-hand, reaches the exact configured threshold on reservation.
  update public.inventory_items set low_stock_threshold_micros=2970000000 where id=ingredient;
  r:=public.reserve_inventory_for_order_v1(s,sale,day_id,worker,requirements,'qa-reserve');
  if r->>'ok' is distinct from 'true' then raise exception 'reserve recipe: %',r; end if;
  r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],current_date,current_date);
  if r->>'lowStockCount' is distinct from '1' or r->>'outOfStockCount' is distinct from '0' then raise exception 'dashboard reservation threshold mismatch: %',r; end if;
  r:=public.read_admin_stock_alert_counts_v1(e,array[s]);
  if r->>'lowStockCount' is distinct from '1' or r->>'outOfStockCount' is distinct from '0' then raise exception 'live stock count differs from dashboard: %',r; end if;
  r:=public.read_admin_stock_alert_counts_v1(gen_random_uuid(),array[s]);
  if r->>'code' is distinct from 'permission_forbidden' then raise exception 'unauthorized stock alerts exposed: %',r; end if;
  r:=public.read_admin_stock_alert_counts_v1(e,array[s,gen_random_uuid()]);
  if r->>'code' is distinct from 'permission_forbidden' then raise exception 'foreign-shop stock alerts exposed: %',r; end if;
  if has_function_privilege('anon','public.read_admin_stock_alert_counts_v1(uuid,uuid[])','execute') or has_function_privilege('authenticated','public.read_admin_stock_alert_counts_v1(uuid,uuid[])','execute') then raise exception 'stock counts client RPC grants'; end if;
  update public.inventory_items set low_stock_threshold_micros=500000000 where id=ingredient;
  r:=public.consume_inventory_for_order_v1(s,sale,worker,'qa-consume');
  if r->>'ok' is distinct from 'true' then raise exception 'consume recipe: %',r; end if;
  r:=public.consume_inventory_for_order_v1(s,sale,worker,'qa-consume');
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'consume replay: %',r; end if;
  select on_hand_micros into post_balance from private.inventory_balance_v1(s,ingredient);
  if post_balance is distinct from 2970000000::bigint then raise exception 'recipe did not debit exactly 30 g: %',post_balance; end if;
  if not exists(select 1 from public.read_admin_inventory_balances_v1(e,s) q
    where q.inventory_item_id=ingredient and q.on_hand_micros=2970000000 and q.reserved_micros=0 and q.available_micros=2970000000) then
    raise exception 'Admin inventory balance differs from canonical ledger';
  end if;

  insert into public.admin_reason_codes(id,business_id,shop_id,reason_key,family,label,updated_by_employee_id)
    values(reason_adjust,b,s,'qa_count','STOCK_ADJUSTMENT','QA count',e);
  r:=public.post_inventory_adjustment_v1(e,s,ingredient,100000000,reason_adjust,null,'qa-adjust',false);
  if r->>'ok' is distinct from 'true' or r->>'state'='PENDING_APPROVAL' then raise exception 'direct adjustment failed: %',r; end if;
  r:=public.post_inventory_adjustment_v1(e,s,ingredient,100000000,reason_adjust,null,'qa-adjust',false);
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'adjust replay: %',r; end if;
  r:=public.post_inventory_adjustment_v1(e,s,ingredient,200000000,reason_adjust,null,'qa-adjust',false);
  if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'altered replay accepted: %',r; end if;
  insert into public.admin_reason_codes(id,business_id,shop_id,reason_key,family,label,updated_by_employee_id)
    values(reason_waste,b,s,'qa_waste','WASTE','QA waste',e);
  r:=public.post_inventory_waste_v1(e,s,ingredient,10000000,reason_waste,null,'qa-waste',false);
  if r->>'ok' is distinct from 'true' then raise exception 'waste: %',r; end if;
  r:=public.post_inventory_waste_v1(e,s,ingredient,10000000,reason_waste,null,'qa-waste',false);
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'waste replay: %',r; end if;
  r:=public.post_inventory_waste_v1(e,s,ingredient,20000000,reason_waste,null,'qa-waste',false);
  if r->>'code' is distinct from 'idempotency_conflict' then raise exception 'altered waste replay: %',r; end if;
  update public.orders set status='DONE' where id=sale;
  update public.business_days set status='CLOSED',ended_at=now(),ended_by_worker_id=worker where id=day_id;
  r:=public.begin_stocktake_v1(e,s,jsonb_build_array(ingredient),'qa-count');
  if r->>'ok' is distinct from 'true' then raise exception 'begin stocktake: %',r; end if;
  count_id:=(r->>'stocktakeId')::uuid;
  count_lines:=jsonb_build_array(jsonb_build_object('inventoryItemId',ingredient,'actualCountMicros',3050000000));
  r:=public.save_admin_stocktake_draft_v1(e,s,count_id,0,count_lines,'qa-count-save');
  if r->>'ok' is distinct from 'true' or (r->>'draftRevision')::int is distinct from 1 then raise exception 'autosave count: %',r; end if;
  select on_hand_micros into post_balance from private.inventory_balance_v1(s,ingredient);
  if post_balance is distinct from 3060000000::bigint then raise exception 'autosave moved stock: %',post_balance; end if;
  if (select actual_count_micros from public.stocktake_lines where stocktake_id=count_id and inventory_item_id=ingredient)
       is distinct from 3050000000::bigint then raise exception 'draft count not persisted'; end if;
  begin
    update public.stocktake_lines set posting_expected_on_hand_micros=3060000000,variance_micros=0 where stocktake_id=count_id;
    raise exception 'invalid accounting variance accepted';
  exception when check_violation then null;
  end;
  r:=public.post_stocktake_v1(e,s,count_id,count_lines,'qa-count-post');
  if r->>'ok' is distinct from 'true' then raise exception 'post physical count: %',r; end if;
  select on_hand_micros into post_balance from private.inventory_balance_v1(s,ingredient);
  if post_balance is distinct from 3050000000::bigint then raise exception 'count not applied: %',post_balance; end if;
  r:=public.post_stocktake_v1(e,s,count_id,count_lines,'qa-count-post');
  if r->>'idempotentReplay' is distinct from 'true' then raise exception 'count replay: %',r; end if;
  select count(*) into post_balance from public.inventory_items where shop_id=s;
  if post_balance<>1 then raise exception 'duplicate canonical inventory items'; end if;
  -- An active manual item with no stock must also be counted, independently of recipe use.
  r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Napkins","unitLabel":"pack","trackingMode":"BULK_MANUAL","lowStockThresholdMicros":2000000}'::jsonb,'qa-napkins');
  if r->>'ok' is distinct from 'true' then raise exception 'bulk create failed: %',r; end if;
  ingredient:=(r->>'entityId')::uuid;
  r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],current_date,current_date);
  if r->>'outOfStockCount' is distinct from '1' then raise exception 'dashboard ignores manual stock: %',r; end if;
  r:=public.post_inventory_adjustment_v1(e,s,ingredient,2000000,reason_adjust,null,'qa-napkins-stock',false);
  if r->>'ok' is distinct from 'true' then raise exception 'bulk adjustment failed: %',r; end if;
  r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],current_date,current_date);
  if r->>'lowStockCount' is distinct from '1' or r->>'outOfStockCount' is distinct from '0' then raise exception 'dashboard bulk boundary mismatch: %',r; end if;
  update public.inventory_items set active=false where id=ingredient;
  r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],current_date,current_date);
  if r->>'lowStockCount' is distinct from '0' or r->>'outOfStockCount' is distinct from '0' then raise exception 'dashboard archived item mismatch: %',r; end if;
  raise notice 'PASS stock alert dashboard reservation, bulk boundary and archived exclusion';
  raise notice 'PASS canonical item, casefold duplicate, conversion, 3 bottles = 3000 g, weighted cost, receipt, published recipe, 30g inventory consumption, adjustment/waste replay, autosave and stocktake posting';
end $$;
rollback;
