-- Disposable test only. Real purchase RPCs keep the current base and conversion snapshot.
begin;
do $$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); item uuid; supplier uuid; po uuid; line_id uuid; r jsonb; lines jsonb; rec jsonb; before_count bigint; balance bigint; historical_factor bigint;
begin
 insert into public.businesses(id,name) values(b,'Units QA');
 insert into public.shops(id,name,active) values(s,'Units QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Beef","unitLabel":"KG","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":1000000}'::jsonb,'unit-beef'); if r->>'ok'<>'true' then raise exception 'item %',r;end if;item:=(r->>'entityId')::uuid;
 r:=public.create_supplier_v1(e,b,s,'Unit QA Supplier',null,null,null,'unit-supplier');supplier:=(r->>'supplierId')::uuid;
 lines:=jsonb_build_array(jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','g','orderedPurchaseUnitsMicros',150000000,'expectedPurchaseUnitCostMinor',50));
 r:=public.create_purchase_order_v1(e,b,s,supplier,'test',null,lines,'unit-po');if r->>'ok' is distinct from 'true' then raise exception 'automatic grams accepted without configured conversion: %',r;end if;po:=(r->>'purchaseOrderId')::uuid;
 select id,base_micros_per_purchase_unit into line_id,historical_factor from public.purchase_order_lines where purchase_order_id=po;
 if historical_factor<>1000 or (select ordered_base_micros from public.purchase_order_lines where id=line_id)<>150000 then raise exception 'wrong grams factor';end if;
 -- Existing PO editing uses an equally authoritative factor, not a separate conversion list.
 lines:=jsonb_build_array(jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','g','orderedPurchaseUnitsMicros',250000000,'expectedPurchaseUnitCostMinor',50));
 r:=public.replace_draft_purchase_order_lines_v1(e,s,po,1,lines,'unit-replace');if r->>'ok' is distinct from 'true' then raise exception 'automatic change %',r;end if;
 select id into line_id from public.purchase_order_lines where purchase_order_id=po;
 if (select ordered_base_micros from public.purchase_order_lines where id=line_id)<>250000 then raise exception 'wrong edited base quantity';end if;
 r:=public.order_purchase_order_v1(e,s,po,2,'unit-order');if r->>'ok' is distinct from 'true' then raise exception 'order %',r;end if;
 rec:=jsonb_build_array(jsonb_build_object('lineId',line_id,'receivedPurchaseUnitsMicros',250000000,'purchaseUnitCostMinor',50));
 r:=public.receive_purchase_order_v1(e,s,po,'unit-receive','test',rec);if r->>'ok' is distinct from 'true' then raise exception 'receive %',r;end if;
 select on_hand_micros into balance from private.inventory_balance_v1(s,item);if balance<>250000 then raise exception 'stock should be .25 kg: %',balance;end if;
 select count(*) into before_count from public.purchase_orders where shop_id=s;
 r:=public.create_purchase_order_v1(e,b,s,supplier,'invalid',null,jsonb_build_array(jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','L','orderedPurchaseUnitsMicros',1000000,'expectedPurchaseUnitCostMinor',50)),'unit-invalid');
 if r->>'code' is distinct from 'purchase_unit_conversion_not_found' or (select count(*) from public.purchase_orders where shop_id=s)<>before_count then raise exception 'cross dimension must be rejected atomically %',r;end if;
 if private.inventory_standard_unit_factor_v1('piece','dozen')<>12000000 or private.inventory_standard_unit_factor_v1('piece','half dozen')<>6000000 or private.inventory_standard_unit_factor_v1('L','ml')<>1000 then raise exception 'standard family parity';end if;
 begin
  insert into public.inventory_unit_conversions(shop_id,inventory_item_id,purchase_unit_label,base_micros_per_purchase_unit,active) values(s,item,'g',13,true);
  raise exception 'standard conversion was overwritten';
 exception when check_violation then null;end;
 r:=public.manage_inventory_definition_v1(e,s,'conversion.create',null,null,jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','box','baseMicrosPerPurchaseUnit',2000000),'unit-pack');if r->>'ok' is distinct from 'true' then raise exception 'custom package %',r;end if;
 if (select base_micros_per_purchase_unit from public.purchase_order_lines where id=line_id)<>1000 then raise exception 'historical snapshot changed';end if;
 raise notice 'unit conversion QA pass: actual create, draft replace, receive, cross-dimension refusal, pack, exact snapshot';
end $$;
rollback;
