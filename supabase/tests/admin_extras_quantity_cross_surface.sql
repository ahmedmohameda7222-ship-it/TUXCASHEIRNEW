-- Actual Admin product publish → public Menu projection and immutable POS config.
begin;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); extra uuid:=gen_random_uuid();
 modifier uuid:=gen_random_uuid(); direct uuid:=gen_random_uuid(); ingredient uuid:=gen_random_uuid();
 r jsonb; public_menu jsonb; bundle jsonb; historical jsonb; v bigint; op integer; q integer;
begin
 insert into public.businesses(id,name) values(b,'Extra quantity QA');
 insert into public.shops(id,name,active) values(s,'Extra quantity QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(c,s,'burgers','QA burgers',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(p,s,c,'qa-burger','QA burger',19000,'TUX',true,false,false,0,false),
       (p2,s,c,'qa-other','QA other',20000,'TUX',true,false,false,1,false),
       (extra,s,c,'qa-patty','QA patty',1500,null,true,false,false,2,false);
 insert into public.modifiers(id,shop_id,name,price_minor,standalone_product_id,active,sort_order)
 values(modifier,s,'Patty',1500,extra,true,0),(direct,s,'Sauce',500,null,true,1);
 insert into public.product_modifiers(shop_id,product_id,modifier_id,max_quantity,sort_order)
 values(s,p,modifier,1,0),(s,p,direct,1,1),(s,p2,modifier,2,0);
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active)
 values(ingredient,s,'Beef','g','RECIPE_TRACKED',true);
 insert into public.recipe_lines(shop_id,product_id,inventory_item_id,quantity_micros) values(s,extra,ingredient,250000);
 r:=public.publish_admin_catalog_change_v1(e,s,0,gen_random_uuid(),jsonb_build_object('kind','reorder','collection','products','categoryId',c,'orderedIds',jsonb_build_array(p,p2,extra)));
 if r->>'ok' is distinct from 'true' then raise exception 'baseline catalog failed %',r; end if;
 v:=(r->>'publishVersion')::bigint; op:=(r->>'operationsConfigurationVersion')::integer;
 select bundle_json into historical from public.operations_configuration_snapshots where shop_id=s and version=op;
 if not exists(select 1 from jsonb_array_elements(historical#>'{snapshot,productModifierLinks}') x where x->>'productId'=p::text and x->>'modifierId'=modifier::text and x->>'maxQuantity'='1') then raise exception 'baseline max1 missing';end if;
 -- Use the actual Admin Product advanced settings payload, not a direct UPDATE.
 foreach q in array array[3,1] loop
   r:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object(
     'kind','product','create',false,'product',jsonb_build_object('id',p,'shopId',s),
     'advanced',jsonb_build_object('modifierLinks',jsonb_build_array(
       jsonb_build_object('shopId',s,'productId',p,'modifierId',modifier,'maxQuantity',q,'sortOrder',0),
       jsonb_build_object('shopId',s,'productId',p,'modifierId',direct,'maxQuantity',1,'sortOrder',1)),
       'comboBeverageOptions','[]'::jsonb,'recipeLines','[]'::jsonb)));
   if r->>'ok' is distinct from 'true' then raise exception 'Admin extra max publish failed %',r;end if;
   v:=(r->>'publishVersion')::bigint;
   public_menu:=public.read_catalog_public_v1(s);
   select bundle_json into bundle from public.operations_configuration_snapshots where shop_id=s and version=(r->>'operationsConfigurationVersion')::int;
   if not exists(select 1 from jsonb_array_elements(public_menu->'productModifierLinks') x where x->>'product_id'=p::text and x->>'modifier_id'=modifier::text and (x->>'max_quantity')::int=q)
      or not exists(select 1 from jsonb_array_elements(bundle#>'{snapshot,productModifierLinks}') x where x->>'productId'=p::text and x->>'modifierId'=modifier::text and (x->>'maxQuantity')::int=q) then raise exception 'Admin/Menu/POS max mismatch %',q;end if;
   if not exists(select 1 from jsonb_array_elements(public_menu->'productModifierLinks') x where x->>'product_id'=p2::text and x->>'modifier_id'=modifier::text and x->>'max_quantity'='2')
     or not exists(select 1 from jsonb_array_elements(bundle#>'{snapshot,modifiers}') x where x->>'id'=modifier::text and x->>'standaloneProductId'=extra::text and x->>'priceMinor'='1500')
     or not exists(select 1 from jsonb_array_elements(bundle#>'{snapshot,recipeLines}') x where x->>'productId'=extra::text and x->>'inventoryItemId'=ingredient::text and x->>'quantityMicros'='250000') then raise exception 'Unrelated product, modifier price, or recipe mapping lost';end if;
 end loop;
 if (select bundle_json from public.operations_configuration_snapshots where shop_id=s and version=op) is distinct from historical then raise exception 'historic max1 snapshot mutated';end if;
end $$;
rollback;
