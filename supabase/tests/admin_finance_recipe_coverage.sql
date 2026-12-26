-- Real PostgreSQL verification, no persistence.  A payment without a recorded
-- recipe/cost cannot legitimately be presented as profit.
begin;
do $$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid();
 cat uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); o uuid:=gen_random_uuid();
 pm uuid:=gen_random_uuid(); ingredient uuid:=gen_random_uuid(); o2 uuid:=gen_random_uuid();
 r jsonb; today date:=(now() at time zone 'Africa/Cairo')::date;
begin
 insert into public.businesses(id,name) values(b,'Finance coverage QA');
 insert into public.shops(id,name,active) values(s,'Finance coverage QA',true);
 insert into public.business_shops values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA cashier','qa-fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(d,s,'OPEN',now(),w);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take away','TAKE_AWAY',0);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Cash','CASH',false,true,0);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'qa','QA',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(p,s,cat,'qa-product','QA burger',10000,'TUX',true,false,false,0,false);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json)
 values(s,1,'{"snapshot":{"recipeLines":[],"modifiers":[]}}'::jsonb);
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
 order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,done_at)
 values(o,s,d,1,'qa-cost-order','POS','DONE',w,'QA cashier',ot,'Take away','TAKE_AWAY',10000,10000,now(),now(),1,now());
 insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position)
 values(gen_random_uuid(),s,o,p,'QA burger',10000,1,1);
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at)
 values(gen_random_uuid(),s,o,1,pm,'Cash','CASH',10000,10000,0,now());
 r:=public.finance_day_report_v1(e,s,d);
 if r->>'estimatedOperatingProfitMinor' is not null or r->>'missingInventoryCostCount' is distinct from '1' then raise exception 'unverified sales wrongly presented as business-day profit: %',r; end if;
 r:=public.admin_finance_report_query_v2(e,array[s],'profit',today,today,20,0,null,'{}');
 if r#>>'{summary,totalAmountMinor}' is not null or r#>>'{summary,incompleteCostEvents}' is distinct from '1' then raise exception 'unverified sales wrongly presented as calendar profit: %',r; end if;
 r:=public.admin_finance_report_query_v1(e,array[s],'profit',today,today,20,0,null);
 if r#>>'{summary,totalAmountMinor}' is not null then raise exception 'legacy report falsely reports profit: %',r; end if;
 r:=public.admin_finance_report_query_v2(e,array[s],'profit',today,today,20,0,'POS','{}');
 if r->>'code' is distinct from 'report_filters_invalid' then raise exception 'unsupported profit source filter accepted: %',r; end if;
 r:=public.admin_finance_report_query_v2(e,array[s],'sales',today,today,20,0,null,'{}');
 if r#>>'{summary,totalAmountMinor}' is distinct from '10000' then raise exception 'sales incorrectly hidden: %',r; end if;
 r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],today,today);
 if r->>'estimatedOperatingProfitMinor' is not null then raise exception 'Home falsely reports complete profit: %',r; end if;
 -- Current recipe editing must not retroactively grant historical cost coverage.
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,low_stock_threshold_micros,active)
 values(ingredient,s,'QA ingredient','g','RECIPE_TRACKED',0,true);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json)
 values(s,2,jsonb_build_object('snapshot',jsonb_build_object('recipeLines',jsonb_build_array(jsonb_build_object('productId',p,'inventoryItemId',ingredient,'quantityMicros',1000000)),'modifiers','[]'::jsonb)));
 r:=public.finance_day_report_v1(e,s,d);
 if r->>'estimatedOperatingProfitMinor' is not null then raise exception 'later recipe incorrectly repaired history: %',r; end if;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
 order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,done_at)
 values(o2,s,d,2,'qa-cost-order2','POS','DONE',w,'QA cashier',ot,'Take away','TAKE_AWAY',10000,10000,now(),now(),2,now());
 insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position)
 values(gen_random_uuid(),s,o2,p,'QA burger',10000,1,1);
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at)
 values(gen_random_uuid(),s,o2,1,pm,'Cash','CASH',10000,10000,0,now());
 if not private.order_recipe_cost_coverage_missing_v1(s,o2,2) then raise exception 'missing consumption accepted'; end if;
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,idempotency_key,created_at,unit_cost_minor)
 values(gen_random_uuid(),s,d,ingredient,'BULK_STOCK_RECEIVED',2000000,w,'qa-profit-stock',now(),100);
 insert into public.inventory_cost_state(shop_id,inventory_item_id,weighted_unit_cost_minor,version)
 values(s,ingredient,100,1);
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,order_id,idempotency_key,created_at,unit_cost_minor)
 values(gen_random_uuid(),s,d,ingredient,'ORDER_CONSUMPTION',-500000,w,o2,'qa-profit-partial',now(),100);
 if not private.order_recipe_cost_coverage_missing_v1(s,o2,2) then raise exception 'partial consumption accepted'; end if;
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,order_id,idempotency_key,created_at,unit_cost_minor)
 values(gen_random_uuid(),s,d,ingredient,'ORDER_CONSUMPTION',-500000,w,o2,'qa-profit-complete',now(),100);
 if private.order_recipe_cost_coverage_missing_v1(s,o2,2) then raise exception 'complete recipe coverage rejected'; end if;
 r:=public.finance_day_report_v1(e,s,d);
 if r->>'missingInventoryCostCount' is distinct from '1' then raise exception 'known cost counted as missing or unknown order hidden: %',r; end if;
 raise notice 'PASS missing historical recipe suppresses profit but preserves sales, Home and historical truth';
end $$;
rollback;
