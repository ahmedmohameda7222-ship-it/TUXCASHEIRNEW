-- Disposable native PostgreSQL only. No live data or deployment.
begin;
do $test$
declare s uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); x uuid:=gen_random_uuid(); i uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); opt uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); oid uuid:=gen_random_uuid(); defs jsonb; bundle jsonb; e jsonb; bad jsonb; begin
 insert into public.shops(id,name) values(s,'Removal QA');
 insert into public.menu_categories(id,shop_id,name,slug,sort_order,active) values(c,s,'QA Burger','qa-burger',0,true);
 insert into public.products(id,shop_id,category_id,name,slug,price_minor,active,sold_out,is_combo,sort_order) values(p,s,c,'QA Burger','qa-burger',10000,true,false,false,0),(x,s,c,'Extra onion','extra-onion',1000,true,false,false,1);
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active) values(i,s,'Onion','kg','RECIPE_TRACKED',true);
 insert into public.recipe_lines(shop_id,product_id,inventory_item_id,quantity_micros) values(s,p,i,1000000),(s,x,i,500000);
 insert into public.modifiers(id,shop_id,name,price_minor,standalone_product_id,active,sort_order) values(m,s,'Extra onion',1000,x,true,0);
 insert into public.product_modifiers(shop_id,product_id,modifier_id,max_quantity,sort_order) values(s,p,m,1,0);
 defs:=jsonb_build_array(jsonb_build_object('id',opt,'label','Onion','inventoryItemId',i));
 bundle:=private.build_admin_catalog_bundle_v1(s,1,now());
 select jsonb_set(bundle,'{snapshot,products}',jsonb_agg(case when value->>'id'=p::text then value||jsonb_build_object('removableIngredients',defs) else value end order by ord)) into bundle from jsonb_array_elements(bundle#>'{snapshot,products}') with ordinality as a(value,ord);
 -- Existing catalog data has no generated labels. Only the exact owner draft defines them.
 perform private.validate_admin_catalog_bundle_v1(s,bundle);
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at) values(s,1,bundle,now());
 if (select removable_ingredients from public.products where id=p) is distinct from defs then raise exception 'Canonical materialization lost definitions';end if;
 if (private.build_admin_catalog_bundle_v1(s,2,now())#>'{snapshot,products}')::text not like '%removableIngredients%' then raise exception 'Catalog builder lost definitions';end if;
 if public.read_catalog_public_v1(s)::text like '%inventoryItemId%' or public.read_catalog_public_v1(s)::text not like '%removable_ingredients%' then raise exception 'Public projection leaked mapping or lost label';end if;
 e:=jsonb_build_object('payload',jsonb_build_object('configurationVersion',1,'order',jsonb_build_object('source','POS','id',oid,'items',jsonb_build_array(jsonb_build_object('productId',p,'quantity',2,'removedIngredients',defs,'modifiers',jsonb_build_array(jsonb_build_object('modifierId',m,'quantity',1)),'comboBeverages','[]'::jsonb))),'inventoryMovements',jsonb_build_array(jsonb_build_object('itemId',i,'movementType','ORDER_RESERVATION','quantityDeltaMicros',0,'reservedDeltaMicros',1000000))));
 perform private.assert_operations_placement_inventory_requirements_v1(s,e);
 foreach bad in array array[jsonb_set(e,'{payload,inventoryMovements,0,reservedDeltaMicros}','3000000'),jsonb_set(e,'{payload,order,items,0,removedIngredients,0,label}','"Forged"'),jsonb_set(e,'{payload,order,items,0,removedIngredients}',defs||defs)] loop
  begin perform private.assert_operations_placement_inventory_requirements_v1(s,bad);raise exception 'Invalid removal accepted';exception when others then if sqlerrm<>'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH' then raise;end if;end;
 end loop;
 -- A stale terminal cannot accept an online order while dropping its immutable removal.
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor) values(req,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','QA','01012345678',jsonb_build_array(jsonb_build_object('productId',p,'quantity',2,'removedIngredients',defs)),22000);
 e:=jsonb_set(jsonb_set(e,'{payload,order,source}','"ONLINE"'),'{payload,order,idempotencyKey}',to_jsonb(req::text));
 perform private.assert_operations_placement_inventory_requirements_v1(s,e);
 bad:=jsonb_set(e#-'{payload,order,items,0,removedIngredients}','{payload,inventoryMovements,0,reservedDeltaMicros}','3000000');
 begin perform private.assert_operations_placement_inventory_requirements_v1(s,bad);raise exception 'Old terminal silently dropped online request ingredient';exception when others then if sqlerrm<>'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH' then raise;end if;end;
 raise notice 'PASS owner-configured published definitions, public labels only, base-only stock, exact online intent, duplicate/forgery/old-terminal rejection';
end $test$;
rollback;
begin;
do $profit$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); pm uuid:=gen_random_uuid(); omitted uuid:=gen_random_uuid(); eaten uuid:=gen_random_uuid(); opt uuid:=gen_random_uuid(); def jsonb; result jsonb; today date:=(now() at time zone 'Africa/Cairo')::date;
begin
 insert into public.businesses(id,name) values(b,'Ingredient removal profit QA');insert into public.shops(id,name,active) values(s,'Ingredient removal profit QA',true);insert into public.business_shops values(b,s);insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA cashier','qa-fake',true);insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(d,s,'OPEN',now(),w);insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take away','TAKE_AWAY',0);insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Cash','CASH',false,true,0);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'qa','QA',0,true);insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller) values(p,s,cat,'qa-product','QA burger',10000,'TUX',true,false,false,0,false);
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,low_stock_threshold_micros,active) values(omitted,s,'Onion','g','RECIPE_TRACKED',0,true),(eaten,s,'Meat','g','RECIPE_TRACKED',0,true);
 def:=jsonb_build_array(jsonb_build_object('id',opt,'label','Onion','inventoryItemId',omitted));
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,1,jsonb_build_object('snapshot',jsonb_build_object('products',jsonb_build_array(jsonb_build_object('id',p,'removableIngredients',def)),'recipeLines',jsonb_build_array(jsonb_build_object('productId',p,'inventoryItemId',omitted,'quantityMicros',1000000),jsonb_build_object('productId',p,'inventoryItemId',eaten,'quantityMicros',1000000)),'modifiers','[]'::jsonb)));
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,configuration_version,done_at) values(o,s,d,1,'qa-cost-order-'||o::text,'POS','DONE',w,'QA cashier',ot,'Take away','TAKE_AWAY',10000,10000,now(),now(),1,now());
 insert into public.order_items(id,shop_id,order_id,product_id,product_name_snapshot,unit_price_minor,quantity,line_position,snapshot_json) values(gen_random_uuid(),s,o,p,'QA burger',10000,1,1,jsonb_build_object('removedIngredients',def));insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at) values(gen_random_uuid(),s,o,1,pm,'Cash','CASH',10000,10000,0,now());
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,idempotency_key,created_at,unit_cost_minor) values(gen_random_uuid(),s,d,eaten,'BULK_STOCK_RECEIVED',1000000,w,'qa-profit-stock-'||o::text,now(),125);
 insert into public.inventory_cost_state(shop_id,inventory_item_id,weighted_unit_cost_minor,version) values(s,eaten,125,1);
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,order_id,idempotency_key,created_at,unit_cost_minor) values(gen_random_uuid(),s,d,eaten,'ORDER_CONSUMPTION',-1000000,w,o,'qa-profit-consumed-'||o::text,now(),125);
 if private.order_recipe_cost_coverage_missing_v1(s,o,1) or private.simple_report_missing_recipe_count_v1(b,s,today,today)<>0 then raise exception 'Omitted ingredient wrongly makes COGS unknown';end if;
 result:=public.simple_report_v1(e,s,'profit',today,today);
 if result->>'netSalesMinor' is distinct from '10000' or (result->>'cogsMinor')::numeric is distinct from 125 or (result->>'operatingProfitMinor')::numeric is distinct from 9875 then raise exception 'Removal profit changed expected actual COGS/price: %',result;end if;
 raise notice 'PASS actual owner profit unchanged sale 10000, only consumed ingredient cost125, operating profit9875, no artificial unknown cost';
end $profit$;
rollback;
begin;
do $publish$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); unrelated uuid:=gen_random_uuid(); opt uuid:=gen_random_uuid(); defs jsonb; patch jsonb; result jsonb; v bigint; config_v int; original jsonb;begin
 insert into public.businesses(id,name) values(b,'Kitchen-only publication QA');insert into public.shops(id,name,active) values(s,'Kitchen-only publication QA',true);insert into public.business_shops values(b,s);insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(c,s,'burgers','QA',0,true);insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller) values(p,s,c,'qa-product','QA burger',10000,'TUX',true,false,false,0,false);
 result:=public.publish_admin_catalog_change_v1(e,s,0,gen_random_uuid(),jsonb_build_object('kind','reorder','collection','products','categoryId',c,'orderedIds',jsonb_build_array(p)));
 if result->>'ok' is distinct from 'true' then raise exception 'Initial actual catalog publication failed: %',result;end if;
 v:=(result->>'publishVersion')::bigint;config_v:=(result->>'operationsConfigurationVersion')::int;select bundle_json into original from public.operations_configuration_snapshots where shop_id=s and version=config_v;
 defs:=jsonb_build_array(jsonb_build_object('id',opt,'label','Onion','inventoryItemId',null));
 patch:=jsonb_build_object('kind','product','create',false,'product',jsonb_build_object('id',p,'shopId',s,'removableIngredients',defs));
 result:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),patch);
 if result->>'ok' is distinct from 'true' or (select removable_ingredients from public.products where id=p) is distinct from defs then raise exception 'Owner kitchen-only publication failed: %',result;end if;
 if (select bundle_json from public.operations_configuration_snapshots where shop_id=s and version=config_v) is distinct from original then raise exception 'Historical release changed';end if;
 v:=(result->>'publishVersion')::bigint;
 -- A later unrelated direct product change must retain the opt-in definitions.
 result:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object('kind','product','create',false,'product',jsonb_build_object('id',p,'shopId',s,'priceMinor',12000)));
 if result->>'ok' is distinct from 'true' or (select removable_ingredients from public.products where id=p) is distinct from defs then raise exception 'Unrelated publication lost ingredient selection';end if;
 v:=(result->>'publishVersion')::bigint;
 begin result:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_set(patch,'{product,removableIngredients,0,inventoryItemId}',to_jsonb(unrelated)));raise exception 'Invented mapping accepted';exception when others then if sqlerrm<>'TUX_INVALID_REMOVABLE_INGREDIENT' then raise;end if;end;
 if (select max(publish_version) from public.catalog_publish_versions where shop_id=s)<>v then raise exception 'Invalid publication advanced version';end if;
 if (select removable_ingredients from public.products where id=p) is distinct from defs then raise exception 'Invalid publication changed definitions';end if;
 raise notice 'PASS actual owner publication with zero recipes, unrelated price edit preserves choices, invented mapping rolls back, previous release unchanged';
end $publish$;
rollback;
