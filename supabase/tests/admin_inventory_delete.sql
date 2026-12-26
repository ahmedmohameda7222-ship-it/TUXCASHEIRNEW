begin;
do $$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 item uuid; cat uuid:=gen_random_uuid(); prod uuid:=gen_random_uuid(); count_id uuid; supplier uuid; po uuid;
 r jsonb; v bigint:=1; cmd text:='qa-delete-final';
begin
 insert into public.businesses(id,name) values(b,'Inventory delete QA');
 insert into public.shops(id,name,active) values(s,'Inventory delete QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true),(a,b,'Admin','ADMIN',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s),(b,a,s);
 insert into public.admin_employee_permissions(business_id,employee_id,permission_key,effect) values(b,a,'purchasing.manage','ALLOW');
 r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Retirement fixture","unitLabel":"kg","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":0}'::jsonb,'qa-delete-setup');
 if r->>'ok' is distinct from 'true' then raise exception 'setup %',r; end if;
 item:=(r->>'entityId')::uuid;
 r:=public.manage_inventory_definition_v1(a,s,'item.delete',item,v,'{}','qa-delete-not-owner');
 if r->>'code' is distinct from 'inventory_delete_owner_required' then raise exception 'nonowner delete accepted %',r; end if;
 r:=public.manage_inventory_definition_v1(a,s,'item.archive',item,v,'{}','qa-archive-not-owner');
 if r->>'code' is distinct from 'inventory_delete_owner_required' then raise exception 'archive bypass %',r; end if;
 r:=public.post_inventory_adjustment_v2(e,s,item,1000000,'Received test stock',null,'qa-delete-add',false);
 if r->>'ok' is distinct from 'true' then raise exception 'stock setup %',r; end if;
 r:=public.manage_inventory_definition_v1(e,s,'item.delete',item,v,'{}','qa-delete-stock');
 if r->>'code' is distinct from 'inventory_delete_stock_conflict' then raise exception 'stock deletion accepted %',r; end if;
 r:=public.post_inventory_waste_v2(e,s,item,1000000,'Consumed test stock',null,'qa-delete-use',false);
 if r->>'ok' is distinct from 'true' then raise exception 'clear stock %',r; end if;

 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'burgers','QA burgers',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(prod,s,cat,'delete-ingredient-test','QA burger',1500,'TUX',true,false,false,0,false);
 insert into public.recipe_lines(shop_id,product_id,inventory_item_id,quantity_micros) values(s,prod,item,100000);
 r:=public.manage_inventory_definition_v1(e,s,'item.delete',item,v,'{}','qa-delete-recipe');
 if r->>'code' is distinct from 'inventory_delete_recipe_conflict' then raise exception 'active recipe deletion accepted %',r; end if;
 update public.products set active=false where id=prod;

 r:=public.begin_stocktake_v1(e,s,jsonb_build_array(item),'qa-delete-count');
 if r->>'ok' is distinct from 'true' then raise exception 'count setup %',r; end if;
 count_id:=(r->>'stocktakeId')::uuid;
 r:=public.manage_inventory_definition_v1(e,s,'item.delete',item,v,'{}','qa-delete-pending-count');
 if r->>'code' is distinct from 'inventory_delete_count_conflict' then raise exception 'pending count deletion accepted %',r; end if;
 update public.stocktakes set status='CANCELLED' where id=count_id;

 r:=public.create_supplier_v1(e,b,s,'Delete fixture supplier',null,null,null,'qa-delete-supplier');
 if r->>'ok' is distinct from 'true' then raise exception 'supplier setup %',r; end if;
 supplier:=(r->>'supplierId')::uuid;
 r:=public.create_purchase_order_v1(e,b,s,supplier,'QA-PO',null,
   jsonb_build_array(jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','kg','orderedPurchaseUnitsMicros',1000000,'expectedPurchaseUnitCostMinor',100)), 'qa-delete-po');
 if r->>'ok' is distinct from 'true' then raise exception 'purchase setup %',r; end if;
 po:=(r->>'purchaseOrderId')::uuid;
 r:=public.manage_inventory_definition_v1(e,s,'item.delete',item,v,'{}','qa-delete-pending-po');
 if r->>'code' is distinct from 'inventory_delete_pending_conflict' then raise exception 'pending purchase deletion accepted %',r; end if;
 update public.purchase_orders set status='CANCELLED',cancelled_at=now() where id=po;

 r:=public.manage_inventory_definition_v1(e,s,'item.delete',item,v,'{}',cmd);
 if r->>'ok' is distinct from 'true' or r->>'active' is distinct from 'false' then raise exception 'safe deletion failed %',r; end if;
 if not exists(select 1 from public.inventory_items i where i.id=item and not i.active and i.deleted_by_employee_id=e and i.deleted_at is not null and i.definition_version=2) then raise exception 'tombstone invalid'; end if;
 if (select count(*) from public.inventory_movements where inventory_item_id=item)<>2
   or not exists(select 1 from public.stocktake_lines where inventory_item_id=item)
   or not exists(select 1 from public.purchase_order_lines where inventory_item_id=item)
   or not exists(select 1 from public.recipe_lines where inventory_item_id=item)
 then raise exception 'historical rows lost'; end if;
 r:=public.manage_inventory_definition_v1(e,s,'item.delete',item,v,'{}',cmd);
 if r->>'idempotentReplay' is distinct from 'true' then raise exception 'delete retry failed %',r; end if;
 r:=public.manage_inventory_definition_v1(e,s,'item.restore',item,2,'{}','qa-delete-restore');
 if r->>'code' is distinct from 'inventory_item_deleted' then raise exception 'deleted item revived %',r; end if;
 -- New ledger or recipe reference cannot race a deletion with stale active data.
 begin
   perform private.assert_inventory_reference_live_v1(item);
   raise exception 'retired item accepted by reference guard';
 exception when check_violation then
   if sqlerrm<>'TUX_INVENTORY_ITEM_DELETED' then raise; end if;
 end;
 -- Force deferred sellable check now: the inactive historic recipe cannot be
 -- made active again without replacing its retired ingredient.
 begin
   update public.products set active=true where id=prod;
   set constraints inventory_deleted_product_activation_guard immediate;
   raise exception 'product reactivation accepted';
 exception when check_violation then
   if sqlerrm<>'TUX_INVENTORY_ITEM_DELETED' then raise; end if;
 end;
 raise notice 'PASS Inventory delete: owner, zero balance, active recipe, pending count and purchase, immutable history, replay, stale reference/activation';
end $$;
rollback;
