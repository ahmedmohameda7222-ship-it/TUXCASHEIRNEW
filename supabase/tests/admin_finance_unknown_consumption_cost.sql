begin;
do $$
declare
 b uuid; s uuid; e uuid; w uuid; d uuid; ot uuid; cat uuid; p uuid; o uuid; pm uuid; ingredient uuid; original uuid; reversal uuid;
 r jsonb; today date:=(now() at time zone 'Africa/Cairo')::date; cost numeric;
begin
 foreach cost in array array[null::numeric,0::numeric,125::numeric] loop
 b:=gen_random_uuid(); s:=gen_random_uuid(); e:=gen_random_uuid(); w:=gen_random_uuid(); d:=gen_random_uuid(); ot:=gen_random_uuid();cat:=gen_random_uuid();p:=gen_random_uuid();o:=gen_random_uuid();pm:=gen_random_uuid();ingredient:=gen_random_uuid();
 insert into public.businesses(id,name) values(b,'COGS QA'||b::text);
 insert into public.shops(id,name,active) values(s,'COGS QA'||s::text,true);
 insert into public.business_shops values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA cashier','qa-fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(d,s,'OPEN',now(),w);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take away','TAKE_AWAY',0);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Cash','CASH',false,true,0);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'qa','QA',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller) values(p,s,cat,'qa-product','QA burger',10000,'TUX',true,false,false,0,false);
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,low_stock_threshold_micros,active) values(ingredient,s,'QA ingredient','g','RECIPE_TRACKED',0,true);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,1,jsonb_build_object('snapshot',jsonb_build_object('recipeLines',jsonb_build_array(jsonb_build_object('productId',p,'inventoryItemId',ingredient,'quantityMicros',1000000)),'modifiers','[]'::jsonb)));
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,done_at) values(o,s,d,1,'qa-cost-order-'||o::text,'POS','DONE',w,'QA cashier',ot,'Take away','TAKE_AWAY',10000,10000,now(),now(),1,now());
 insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position) values(gen_random_uuid(),s,o,p,'QA burger',10000,1,1);
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at) values(gen_random_uuid(),s,o,1,pm,'Cash','CASH',10000,10000,0,now());
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,idempotency_key,created_at,unit_cost_minor) values(gen_random_uuid(),s,d,ingredient,'BULK_STOCK_RECEIVED',1000000,w,'qa-profit-stock-'||o::text,now(),cost);
 if cost is not null then insert into public.inventory_cost_state(shop_id,inventory_item_id,weighted_unit_cost_minor,version) values(s,ingredient,cost,1); end if;
 original:=gen_random_uuid(); reversal:=gen_random_uuid();
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,order_id,idempotency_key,created_at,unit_cost_minor) values(original,s,d,ingredient,'ORDER_CONSUMPTION',-1000000,w,o,'qa-profit-consumed-'||o::text,now(),cost);
 r:=public.simple_report_v1(e,s,'profit',today,today);
 if r->>'ok' is distinct from 'true' or r->>'netSalesMinor' is distinct from '10000' or (r->>'cogsMinor')::numeric is distinct from cost or (r->>'operatingProfitMinor')::numeric is distinct from 10000-cost then raise exception 'Profit cost % incorrect: %',cost,r; end if;
 r:=public.simple_report_v1(e,s,'inventory-consumption',today,today);
 if r->>'ok' is distinct from 'true' or (r->>'consumedCostMinor')::numeric is distinct from cost or r#>>'{rows,0,usedMicros}' is distinct from '1000000' or (r#>>'{rows,0,consumedCostMinor}')::numeric is distinct from cost then raise exception 'Inventory cost % incorrect: %',cost,r; end if;
 r:=public.simple_report_v1(e,s,'sales',today,today);
 if r->>'netSalesMinor' is distinct from '10000' or r->>'paidOrderCount' is distinct from '1' then raise exception 'Sales suppressed by cost %: %',cost,r; end if;
 raise notice 'PASS actual simple_report_v1 cost %; sale 10000, consumed 1000000 micros, operating profit %',cost,10000-cost;
 -- A stale client-provided cost must not overstate the original reversal.
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,order_id,compensates_movement_id,idempotency_key,created_at,unit_cost_minor) values(reversal,s,d,ingredient,'ORDER_CONSUMPTION_REVERSAL',1000000,w,o,original,'qa-profit-reversal-'||o::text,now(),999);
 if (select unit_cost_minor from public.inventory_movements where id=reversal) is distinct from cost then raise exception 'Reversal did not retain original canonical cost %',cost; end if;
 r:=public.post_inventory_waste_v2(e,s,ingredient,1000000,'QA damage',null,'qa-waste-'||o::text,false);
 if r->>'ok' is distinct from 'true' or (select unit_cost_minor from public.inventory_movements where id=(r->>'movementId')::uuid) is distinct from cost then raise exception 'Waste canonical cost % incorrectly recorded: %',cost,r; end if;
 r:=public.simple_report_v1(e,s,'profit',today,today);
 if (r->>'wasteCostMinor')::numeric is distinct from cost then raise exception 'Waste report cost % incorrect: %',cost,r; end if;
 raise notice 'PASS actual waste report cost %',cost;
 end loop;
end $$;
rollback;
