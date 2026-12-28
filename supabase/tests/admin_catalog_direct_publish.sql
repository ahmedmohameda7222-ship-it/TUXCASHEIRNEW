begin;
do $$
declare
  b uuid := gen_random_uuid(); s uuid := gen_random_uuid(); e uuid := gen_random_uuid();
  c uuid := gen_random_uuid(); p uuid := gen_random_uuid(); p2 uuid := gen_random_uuid();
  x uuid := gen_random_uuid(); command_id uuid := gen_random_uuid();
  ingredient uuid := gen_random_uuid(); extra uuid := gen_random_uuid(); other_shop uuid := gen_random_uuid();
  fresh uuid := gen_random_uuid();
  public_menu jsonb; config jsonb;
  legacy jsonb; result jsonb; replay jsonb; patch jsonb; product jsonb;
  draft_count integer; version_now bigint;
begin
  insert into public.businesses(id,name) values(b,'Catalog direct QA');
  insert into public.shops(id,name,active) values(s,'Catalog direct QA',true);
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
  insert into public.menu_categories(id,shop_id,slug,name,sort_order,active)
    values(c,s,'burgers','Burgers',0,true);
  insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
    values(p,s,c,'burger-a','Burger A',1000,'TUX',true,false,false,0,false),
       (p2,s,c,'burger-b','Burger B',2000,'TUXIFY',true,false,false,10,false);
  insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active)
    values(ingredient,s,'Beef','g','RECIPE_TRACKED',true);
  insert into public.recipe_lines(shop_id,product_id,inventory_item_id,quantity_micros)
    values(s,p2,ingredient,250000);
  insert into public.shops(id,name,active) values(other_shop,'Other QA shop',true);
  legacy:=public.create_catalog_draft_v1(e,s,0,'Fixture legacy unpublished work');
  if legacy->>'ok' <> 'true' then raise exception 'legacy fixture: %',legacy; end if;
  product:=(select value from jsonb_array_elements(legacy->'bundleJson'->'snapshot'->'products') where value->>'id'=p::text);
  product:=product || jsonb_build_object('priceMinor',1500);
  patch:=jsonb_build_object('kind','product','create',false,'product',product);
  result:=public.publish_admin_catalog_change_v1(e,s,0,command_id,patch);
  if result->>'ok'<>'true' then raise exception 'first publish: %',result; end if;
  if (select price_minor from public.products where id=p)<>1500 or
     (select price_minor from public.products where id=p2)<>2000 then raise exception 'product isolation failed'; end if;
  if (select status from public.catalog_drafts where id=(legacy->>'draftId')::uuid)<>'DRAFT'
    then raise exception 'legacy draft mutated'; end if;
  replay:=public.publish_admin_catalog_change_v1(e,s,0,command_id,patch);
  if replay->>'idempotentReplay'<>'true' or replay->>'publishVersion' is distinct from result->>'publishVersion' then
    raise exception 'replay mismatch: %',replay;
  end if;
  replay:=public.publish_admin_catalog_change_v1(e,s,0,command_id,patch||jsonb_build_object('product',product||jsonb_build_object('priceMinor',1600)));
  if replay->>'code'<>'command_id_conflict' then raise exception 'command conflict not rejected: %',replay; end if;
  replay:=public.publish_admin_catalog_change_v1(e,s,0,gen_random_uuid(),patch);
  if replay->>'code'<>'stale_version' then raise exception 'stale version not rejected: %',replay; end if;
  version_now:=(result->>'publishVersion')::bigint;
  select count(*) into draft_count from public.catalog_drafts where shop_id=s;
  replay:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),jsonb_build_object('kind','product','create',true,'product',product));
  if replay->>'ok' is distinct from 'false' or (select count(*) from public.catalog_drafts where shop_id=s)<>draft_count then
    raise exception 'failed direct publish leaked a draft: %',replay;
  end if;
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),
    jsonb_build_object('kind','category','create',true,'definition',jsonb_build_object('id',x,'shopId',s,'slug','new-category','name','New Category','description',null,'sortOrder',10,'active',true)));
  if result->>'ok'<>'true' or not exists(select 1 from public.menu_categories where id=x and shop_id=s) then
    raise exception 'category not published: %',result;
  end if;
  version_now:=(result->>'publishVersion')::bigint;
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),
    jsonb_build_object('kind','reorder','collection','products','categoryId',c,'orderedIds',jsonb_build_array(p2,p)));
  if result->>'ok'<>'true' or (select sort_order from public.products where id=p2)<>0 then
    raise exception 'reorder not published: %',result;
  end if;
  version_now:=(result->>'publishVersion')::bigint;
  x:=gen_random_uuid();
  product:=product || jsonb_build_object('id',x,'slug','photo-product','name','Photo Product','imageKey',b::text||'/'||s::text||'/'||x::text||'/'||gen_random_uuid()::text||'.png');
  patch:=jsonb_build_object('kind','product','create',true,'product',product);
  replay:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),patch);
  if replay->>'code'<>'image_reservation_required' then raise exception 'unreserved photo accepted %',replay; end if;
  replay:=public.reserve_admin_catalog_new_image_v1(e,s,x);
  if replay->>'ok'<>'true' then raise exception 'new photo reservation failed %',replay; end if;
  insert into storage.objects(bucket_id,name) values('catalog-product-images',product->>'imageKey');
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),patch);
  if result->>'ok'<>'true' or (select image_key from public.products where id=x) is distinct from product->>'imageKey' then
     raise exception 'new photo product failed %',result;
  end if;
  if exists(select 1 from private.admin_catalog_new_image_reservations where product_id=x) then raise exception 'photo reservation not consumed'; end if;
  if not exists(select 1 from public.operations_configuration_snapshots where shop_id=s and version=(result->>'operationsConfigurationVersion')::int) then
    raise exception 'missing operations config';
  end if;
  version_now:=(result->>'publishVersion')::bigint;
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),
    jsonb_build_object('kind','modifier','create',true,'definition',jsonb_build_object('id',extra,'shopId',s,'name','Cheese','priceMinor',200,'sortOrder',0,'active',true)));
  if result->>'ok'<>'true' then raise exception 'extra not published %',result; end if;
  version_now:=(result->>'publishVersion')::bigint;
  product:=(select value from jsonb_array_elements((select bundle_json from public.catalog_publish_versions where shop_id=s and publish_version=version_now)->'snapshot'->'products') where value->>'id'=p::text);
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),
    jsonb_build_object('kind','product','create',false,'product',product,'advanced',jsonb_build_object(
      'modifierLinks',jsonb_build_array(jsonb_build_object('shopId',s,'productId',p,'modifierId',extra,'sortOrder',0,'maxQuantity',2)),
      'recipeLines',jsonb_build_array(jsonb_build_object('shopId',s,'productId',p,'inventoryItemId',ingredient,'quantityMicros',1500000)),
      'comboBeverageOptions','[]'::jsonb)));
  if result->>'ok'<>'true' then raise exception 'relations not published %',result; end if;
  if (select quantity_micros from public.recipe_lines where shop_id=s and product_id=p and inventory_item_id=ingredient) is distinct from 1500000
    or (select quantity_micros from public.recipe_lines where shop_id=s and product_id=p2 and inventory_item_id=ingredient) is distinct from 250000
    or not exists(select 1 from public.product_modifiers where shop_id=s and product_id=p and modifier_id=extra and max_quantity=2)
    then raise exception 'recipe or extra scope failed'; end if;
  public_menu:=public.read_catalog_public_v1(s);
  if not exists(select 1 from jsonb_array_elements(public_menu->'products') q where q->>'id'=p::text and (q->>'price_minor')::int=1500)
    or not exists(select 1 from jsonb_array_elements(public_menu->'productModifierLinks') q where q->>'product_id'=p::text and q->>'modifier_id'=extra::text)
    or not exists(select 1 from jsonb_array_elements(public_menu->'products') q where q->>'id'=x::text and q->>'image_key' is not null)
    then raise exception 'public menu projection stale'; end if;
  select bundle_json into config from public.operations_configuration_snapshots where shop_id=s and version=(result->>'operationsConfigurationVersion')::int;
  if not exists(select 1 from jsonb_array_elements(config#>'{snapshot,recipeLines}') q where q->>'productId'=p::text and (q->>'quantityMicros')::bigint=1500000)
    or not exists(select 1 from jsonb_array_elements(config#>'{snapshot,products}') q where q->>'id'=p::text and (q->>'priceMinor')::bigint=1500)
    then raise exception 'operations config projection stale'; end if;
  -- Admin-created direct modifier (no standalone backing product) on a NEW product,
  -- with an omitted optional max quantity. Both customer and Operations projections
  -- must preserve the exact selected link and never attach it to an unrelated burger.
  version_now:=(result->>'publishVersion')::bigint;
  product:=product || jsonb_build_object('id',fresh,'slug','fresh-extra-burger','name','Fresh QA burger','imageKey',null,'priceMinor',2000);
  patch:=jsonb_build_object('kind','product','create',true,'product',product,'advanced',jsonb_build_object(
    'modifierLinks',jsonb_build_array(jsonb_build_object('shopId',s,'productId',fresh,'modifierId',extra,'sortOrder',0,'maxQuantity',null)),
    'recipeLines','[]'::jsonb,'comboBeverageOptions','[]'::jsonb));
  command_id:=gen_random_uuid();
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,command_id,patch);
  if result->>'ok'<>'true' then raise exception 'new direct-extra product not published: %',result;end if;
  replay:=public.publish_admin_catalog_change_v1(e,s,version_now,command_id,patch);
  if replay->>'idempotentReplay'<>'true' or replay->>'publishVersion' is distinct from result->>'publishVersion' then raise exception 'new direct-extra replay mismatch';end if;
  public_menu:=public.read_catalog_public_v1(s);
  select bundle_json into config from public.operations_configuration_snapshots where shop_id=s and version=(result->>'operationsConfigurationVersion')::int;
  if not exists(select 1 from public.product_modifiers where shop_id=s and product_id=fresh and modifier_id=extra and max_quantity is null)
   or exists(select 1 from public.product_modifiers where shop_id=s and product_id=p2 and modifier_id=extra)
   or not exists(select 1 from jsonb_array_elements(public_menu->'modifiers') m where m->>'id'=extra::text and m->'standalone_product_id'='null'::jsonb and (m->>'price_minor')::int=200)
   or not exists(select 1 from jsonb_array_elements(public_menu->'productModifierLinks') q where q->>'product_id'=fresh::text and q->>'modifier_id'=extra::text and q->'max_quantity'='null'::jsonb)
   or not exists(select 1 from jsonb_array_elements(config#>'{snapshot,productModifierLinks}') q where q->>'productId'=fresh::text and q->>'modifierId'=extra::text and q->'maxQuantity'='null'::jsonb)
   or exists(select 1 from jsonb_array_elements(config#>'{snapshot,productModifierLinks}') q where q->>'productId'=p2::text and q->>'modifierId'=extra::text)
  then raise exception 'direct extra not faithfully published or leaked globally';end if;
  version_now:=(result->>'publishVersion')::bigint;
  result:=public.publish_admin_catalog_change_v1(e,s,version_now,gen_random_uuid(),jsonb_build_object('kind','product','create',false,'product',product,'advanced',jsonb_build_object('modifierLinks','[]'::jsonb,'recipeLines','[]'::jsonb,'comboBeverageOptions','[]'::jsonb)));
  if result->>'ok'<>'true' then raise exception 'remove direct-extra link did not publish';end if;
  public_menu:=public.read_catalog_public_v1(s);
  select bundle_json into config from public.operations_configuration_snapshots where shop_id=s and version=(result->>'operationsConfigurationVersion')::int;
  if exists(select 1 from public.product_modifiers where shop_id=s and product_id=fresh and modifier_id=extra)
   or exists(select 1 from jsonb_array_elements(public_menu->'productModifierLinks') q where q->>'product_id'=fresh::text and q->>'modifier_id'=extra::text)
   or exists(select 1 from jsonb_array_elements(config#>'{snapshot,productModifierLinks}') q where q->>'productId'=fresh::text and q->>'modifierId'=extra::text)
   or not exists(select 1 from public.product_modifiers where shop_id=s and product_id=p and modifier_id=extra)
  then raise exception 'direct-extra edit removed wrong link or stale published relation';end if;
  raise notice 'PASS new Admin direct extra relation, idempotent publish, Menu and Operations exact scope, removal';
  begin
    perform public.publish_admin_catalog_change_v1(e,other_shop,0,gen_random_uuid(),patch);
    raise exception 'unauthorized shop accepted';
  exception when others then
    if sqlerrm not like 'TUX_ADMIN_CATALOG%FORBIDDEN%' then raise; end if;
  end;
  if has_function_privilege('authenticated','public.publish_admin_catalog_change_v1(uuid,uuid,bigint,uuid,jsonb)','execute')
    or has_function_privilege('anon','public.publish_admin_catalog_change_v1(uuid,uuid,bigint,uuid,jsonb)','execute')
    then raise exception 'direct command exposed to public client'; end if;
  raise notice 'PASS direct publication, scope, legacy preservation, replay, stale, rollback, category, reorder, recipe/extra, public menu and operations configuration';
end $$;
rollback;
