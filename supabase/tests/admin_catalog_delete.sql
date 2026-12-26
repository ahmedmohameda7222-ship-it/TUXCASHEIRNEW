begin;
do $$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); other_shop uuid:=gen_random_uuid();
 ingredient uuid:=gen_random_uuid(); extra uuid:=gen_random_uuid();
 r jsonb; replay jsonb; patch jsonb; config jsonb; v bigint:=0; cmd uuid:=gen_random_uuid();
 preserved_version bigint; draft_count int;
begin
 insert into public.businesses(id,name) values(b,'Catalog deletion QA');
 insert into public.shops(id,name,active) values(s,'Catalog deletion QA',true), (other_shop,'Foreign shop',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(c,s,'burgers','Delete fixture',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(p,s,c,'deletion-fixture-product','Deletion fixture burger',1500,'TUX',true,false,false,0,false);
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active)
 values(ingredient,s,'Beef','g','RECIPE_TRACKED',true);
 insert into public.recipe_lines(shop_id,product_id,inventory_item_id,quantity_micros) values(s,p,ingredient,250000);
 insert into public.modifiers(id,shop_id,name,price_minor,active,sort_order) values(extra,s,'Extra',100,true,0);
 insert into public.product_modifiers(shop_id,product_id,modifier_id,max_quantity,sort_order) values(s,p,extra,1,0);

 -- Establish a historic release with a live product and recipe.
 r:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object('kind','reorder','collection','products','categoryId',c,'orderedIds',jsonb_build_array(p)));
 if r->>'ok' is distinct from 'true' then raise exception 'baseline release failed %',r; end if;
 v:=(r->>'publishVersion')::bigint; preserved_version:=v;
 select count(*) into draft_count from public.catalog_drafts where shop_id=s;
 r:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object('kind','delete','entity','category','id',c));
 if r->>'code' is distinct from 'catalog_category_has_products' then raise exception 'nonempty category delete accepted %',r; end if;
 r:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object('kind','delete','entity','modifier','id',extra));
 if r->>'code' is distinct from 'catalog_extra_in_use' then raise exception 'linked extra delete accepted %',r; end if;
 if (select count(*) from public.catalog_drafts where shop_id=s)<>draft_count then raise exception 'failed command leaked drafts'; end if;

 patch:=jsonb_build_object('kind','delete','entity','product','id',p);
 r:=public.publish_admin_catalog_change_v1(e,s,v,cmd,patch);
 if r->>'ok' is distinct from 'true' then raise exception 'product delete failed %',r; end if;
 if not exists(select 1 from public.products where id=p and not active and price_minor=1500)
    or not exists(select 1 from public.recipe_lines where product_id=p and quantity_micros=250000)
 then raise exception 'product or recipe facts lost'; end if;
 if exists(select 1 from jsonb_array_elements(public.read_catalog_public_v1(s)->'products') q where q->>'id'=p::text)
 then raise exception 'deleted product still public'; end if;
 select bundle_json into config from public.operations_configuration_snapshots where shop_id=s and version=(r->>'operationsConfigurationVersion')::int;
 if not exists(select 1 from jsonb_array_elements(config#>'{snapshot,products}') q where q->>'id'=p::text and q->>'active'='false')
 then raise exception 'operation configuration missing retired identity'; end if;
 if not exists (
    select 1 from public.catalog_publish_versions pv cross join lateral jsonb_array_elements(pv.bundle_json#>'{snapshot,products}') q
    where pv.shop_id=s and pv.publish_version=preserved_version and q->>'id'=p::text and q->>'active'='true'
 ) then raise exception 'previous release mutated'; end if;
 replay:=public.publish_admin_catalog_change_v1(e,s,v,cmd,patch);
 if replay->>'idempotentReplay' is distinct from 'true' then raise exception 'delete retry not idempotent %',replay; end if;
 replay:=public.publish_admin_catalog_change_v1(e,s,v,cmd,jsonb_build_object('kind','delete','entity','category','id',c));
 if replay->>'code' is distinct from 'command_id_conflict' then raise exception 'changed identity replay accepted %',replay; end if;
 v:=(r->>'publishVersion')::bigint;
 r:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object('kind','delete','entity','category','id',c));
 if r->>'ok' is distinct from 'true' or not exists(select 1 from public.menu_categories where id=c and not active)
 then raise exception 'empty current category delete failed %',r; end if;
 if exists(select 1 from jsonb_array_elements(public.read_catalog_public_v1(s)->'categories') q where q->>'id'=c::text) then raise exception 'deleted category still public'; end if;
 v:=(r->>'publishVersion')::bigint;
 r:=public.publish_admin_catalog_change_v1(e,s,v,gen_random_uuid(),jsonb_build_object('kind','delete','entity','modifier','id',extra));
 if r->>'ok' is distinct from 'true' or not exists(select 1 from public.modifiers where id=extra and not active)
 then raise exception 'extra delete failed %',r; end if;
 if not exists(select 1 from public.product_modifiers where product_id=p and modifier_id=extra) then raise exception 'historic extra relationship lost'; end if;
 begin
   perform public.publish_admin_catalog_change_v1(e,other_shop,0,gen_random_uuid(),patch);
   raise exception 'unauthorized delete accepted';
 exception when others then
   if sqlerrm not like 'TUX_ADMIN_CATALOG%FORBIDDEN%' then raise; end if;
 end;
 raise notice 'PASS Catalog delete: dependencies, replay, history, projections, and authorization';
end $$;
rollback;
