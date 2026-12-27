begin;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); i uuid; countid uuid; r jsonb;
begin
 insert into public.businesses(id,name) values(b,'Unknown count QA');insert into public.shops(id,name,active) values(s,'Unknown count QA',true);insert into public.business_shops values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner QA','OWNER',true);insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Unknown stock","unitLabel":"kg","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":null,"openingQuantityMicros":1000000,"openingUnitCostMinor":null}','opening-count');if r->>'ok' is distinct from 'true' then raise exception 'Opening %',r;end if;i:=(r->>'entityId')::uuid;
 r:=public.begin_stocktake_v1(e,s,jsonb_build_array(i),'begin-count');if r->>'ok' is distinct from 'true' then raise exception 'Count %',r;end if;countid:=(r->>'stocktakeId')::uuid;
 if r#>>'{lines,0,unitCostMinor}' is not null or (select unit_cost_minor from public.stocktake_lines where stocktake_id=countid and inventory_item_id=i) is not null then raise exception 'Stocktake fabricated zero cost %',r;end if;
 r:=public.post_stocktake_v1(e,s,countid,jsonb_build_array(jsonb_build_object('inventoryItemId',i,'actualCountMicros',1500000)),'post-count');if r->>'ok' is distinct from 'true' then raise exception 'Post count %',r;end if;
 if (select on_hand_micros from private.inventory_balance_v1(s,i))<>1500000 or not exists(select 1 from public.inventory_movements where inventory_item_id=i and movement_type='STOCKTAKE_ADJUSTMENT' and quantity_delta_micros=500000 and unit_cost_minor is null) then raise exception 'Count valuation or quantity incorrect';end if;
 raise notice 'Unknown opening stock count PASS: 1kg to 1.5kg, value undefined, quantity exact';
end $$;
rollback;
