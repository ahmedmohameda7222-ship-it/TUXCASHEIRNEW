-- Disposable native PostgreSQL fixture: Admin published price/recipe/purchase/adjustment
-- versus delayed Windows order; RPC supplied with the same mutation shape as materializer.
begin;
do $test$
declare
 pm uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
 bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid();
 product uuid:=gen_random_uuid(); item uuid; o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid();
 mid uuid:=gen_random_uuid(); mid2 uuid:=gen_random_uuid(); o2 uuid:=gen_random_uuid(); line2 uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid(); ev2 uuid:=gen_random_uuid();
 stamp timestamptz:=now()-interval '5 minutes'; p jsonb; r jsonb; env jsonb; plan jsonb;
 mut jsonb; rowdata jsonb; ver integer; publish_ver bigint; txt text;
begin
 insert into public.businesses(id,name) values(b,'Sync QA');
 insert into public.shops(id,name,active) values(s,'Sync QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Windows QA',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',stamp-interval '5 minutes',w);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Fixture payment','DIGITAL',true,true,0);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take away','TAKE_AWAY',0);
 r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"Sync sauce","unitLabel":"KG","trackingMode":"RECIPE_TRACKED","lowStockThresholdMicros":0}'::jsonb,'sync-item');
 if r->>'ok' is distinct from 'true' then raise exception 'item %',r; end if;
 item:=(r->>'entityId')::uuid;
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'sync-category','Sync Category',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(product,s,cat,'sync-product','Sync Product',10000,'TUX',true,false,false,0,false);
 r:=public.create_catalog_draft_v1(e,s,0,'Old fixture');
 p:=(select value from jsonb_array_elements(r#>'{bundleJson,snapshot,products}') where value->>'id'=product::text);
 r:=public.publish_admin_catalog_change_v1(e,s,0,gen_random_uuid(),jsonb_build_object('kind','product','create',false,'product',p,'advanced',jsonb_build_object(
   'modifierLinks','[]'::jsonb,'recipeLines',jsonb_build_array(jsonb_build_object('shopId',s,'productId',product,'inventoryItemId',item,'quantityMicros',1000000)),'comboBeverageOptions','[]'::jsonb)));
 if r->>'ok' is distinct from 'true' then raise exception 'publish old %',r;end if;
 ver:=(r->>'operationsConfigurationVersion')::int; publish_ver:=(r->>'publishVersion')::bigint;
 -- The cashier has an offline committed 100 EGP order consuming 1 kg.
 -- Admin publishes 150 EGP and 2 kg recipe before that order reconnects.
 r:=public.publish_admin_catalog_change_v1(e,s,publish_ver,gen_random_uuid(),jsonb_build_object('kind','product','create',false,'product',p||jsonb_build_object('priceMinor',15000),'advanced',jsonb_build_object(
   'modifierLinks','[]'::jsonb,'recipeLines',jsonb_build_array(jsonb_build_object('shopId',s,'productId',product,'inventoryItemId',item,'quantityMicros',2000000)),'comboBeverageOptions','[]'::jsonb)));
 if r->>'ok' is distinct from 'true' then raise exception 'publish new %',r;end if;
 r:=public.post_inventory_adjustment_v2(e,s,item,5000000,'Initial QA stock',null,'sync-adjust-initial',false);
 if r->>'ok' is distinct from 'true' then raise exception 'initial adjustment %',r;end if;
 r:=public.admin_direct_purchase_command_v1(e,s,jsonb_build_object('type','purchase.create','commandId','sync-purchase','supplierId',null,'note',null,'lines',jsonb_build_array(jsonb_build_object('inventoryItemId',item,'purchaseUnitLabel','kg','quantityMicros',2000000,'unitCostMinor',200)),'paidAmountMinor',400,'paidFrom','OTHER'));
 if r->>'ok' is distinct from 'true' then raise exception 'intervening purchase %',r;end if;
 r:=public.post_inventory_adjustment_v2(e,s,item,-1000000,'Intervening QA stock count',null,'sync-adjust-down',false);
 if r->>'ok' is distinct from 'true' then raise exception 'intervening adjustment %',r;end if;
 if (select on_hand_micros from private.inventory_balance_v1(s,item))<>6000000 then raise exception 'prior canonical stock not 6kg';end if;
 rowdata:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',1,'idempotency_key','sync-order','source','POS','status','ACTIVE',
 'operator_worker_id',w,'operator_name_snapshot','Worker','order_type_id',ot,'order_type_label_snapshot','Take away','order_type_behavior_snapshot','TAKE_AWAY',
 'items_subtotal_minor',10000,'discount_minor',0,'total_minor',10000,'created_at',stamp,'updated_at',stamp,'configuration_version',ver,'operational_revision',0);
 mut:=jsonb_build_array(
 jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',rowdata,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),
 jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Sync Product','unit_price_minor',10000,'quantity',1,'line_position',0)),
 jsonb_build_object('table','inventory_movements','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',mid,'shop_id',s,'business_day_id',bd,'inventory_item_id',item,'movement_type','ORDER_CONSUMPTION','quantity_delta_micros',-1000000,'reserved_delta_micros',0,'worker_id',w,'order_id',o,'idempotency_key','sync-stock','source_kind','OPERATIONS','created_at',stamp)));
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','sync-placement','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,
 'payload',jsonb_build_object('configurationVersion',ver,'order',jsonb_build_object('id',o,'source','POS','items',jsonb_build_array(jsonb_build_object('productId',product,'unitPriceMinor',10000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb))),
 'inventoryMovements',jsonb_build_array(jsonb_build_object('id',mid,'itemId',item,'movementType','ORDER_CONSUMPTION','quantityDeltaMicros',-1000000,'reservedDeltaMicros',0))));
 -- Include the immutable tender row in this historical price/recipe fixture.
 mut:=mut||jsonb_build_array(jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,
  'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',pm,
    'payment_method_label_snapshot','Fixture payment','logic_type_snapshot','DIGITAL','allocated_minor',10000,
    'received_minor',null,'change_minor',null,'created_at',stamp)));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','sync-placement','mutations',mut);
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' then raise exception 'historical placement failed';end if;
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'identical replay failed';end if;
 if (select on_hand_micros from private.inventory_balance_v1(s,item))<>5000000 or (select total_minor from public.orders where id=o)<>10000
 or (select unit_price_minor from public.order_items where id=line)<>10000 or (select price_minor from public.products where id=product)<>15000 then
 raise exception 'reconnect overwrote published price, historical price, or intervening stock';end if;
 -- Same immutable event identity with another content hash must never overwrite.
 begin
 perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan);
 raise exception 'expected protocol conflict';
 exception when raise_exception then if sqlerrm<>'TUX_PROTOCOL_CONFLICT' then raise;end if;end;
 -- Same aggregate revision, distinct envelope and receipt identity: must roll back
 -- instead of silently editing already committed order/line/stock.
 begin
 perform public.ingest_tux_operations_materialization_v1(a,d,jsonb_set(env||jsonb_build_object('eventId',ev2,'idempotencyKey','alternate-placement'),'{payload,inventoryMovements,0,id}',to_jsonb(mid2)),repeat('c',64),
   (plan||jsonb_build_object('eventId',ev2,'idempotencyKey','alternate-placement'))||jsonb_build_object('mutations',
   jsonb_set(jsonb_set(jsonb_set(mut,'{1,row,unit_price_minor}','15000'),'{2,row,id}',to_jsonb(mid2)),'{2,row,idempotency_key}',to_jsonb('alternate-stock'::text))));
 raise exception 'distinct placement receipt accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PROTOCOL_CONFLICT' then raise;end if;end;
 if (select count(*) from public.operations_sync_event_receipts where shop_id=s)<>1 or
 (select unit_price_minor from public.order_items where id=line)<>10000 then raise exception 'conflicting placement wrote partial state';end if;
 -- A deliberately imported legacy order has no placement receipt. A distinct
 -- incoming envelope must not overwrite it or manufacture acceptance.
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
 operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
 items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,configuration_version,operational_revision)
 values(o2,s,bd,99,'imported-order','POS','ACTIVE',w,'Worker',ot,'Take away','TAKE_AWAY',9000,0,9000,stamp,stamp,ver,0);
 begin
 perform public.ingest_tux_operations_materialization_v1(a,d,jsonb_set(env||jsonb_build_object('eventId',ev2,'idempotencyKey','imported-attempt','aggregateId',o2),'{payload,order,id}',to_jsonb(o2)),repeat('e',64),
  plan||jsonb_build_object('eventId',ev2,'idempotencyKey','imported-attempt','mutations',jsonb_set(mut,'{0,row}',rowdata||jsonb_build_object('id',o2,'display_order_no',99,'idempotency_key','imported-order'))));
 raise exception 'imported order overwritten';
 exception when raise_exception then if sqlerrm<>'TUX_PROTOCOL_CONFLICT' then raise;end if;end;
 if (select total_minor from public.orders where id=o2)<>9000 or exists(select 1 from public.operations_sync_event_receipts where event_id=ev2) then raise exception 'legacy order or receipt modified';end if;
 -- Use a different identity for the later independent offline sale.
 o2:=gen_random_uuid();
 -- Missing placement must be recoverable (425, NOT permanent generic 400).
 begin
 perform private.assert_order_transition_precondition_v1(s,jsonb_build_object('payload',jsonb_build_object('order',jsonb_build_object('id',ev2),'transition',jsonb_build_object('fromStatus','ACTIVE','revision',1))));
 raise exception 'expected missing placement';
 exception when raise_exception then if sqlerrm not like 'TUX_DEPENDENCY_MISSING:orders.%' then raise;end if;end;
 -- A delayed revision cannot skip its predecessor.
 begin
 perform private.assert_order_transition_precondition_v1(s,jsonb_build_object('payload',jsonb_build_object('order',jsonb_build_object('id',o),'transition',jsonb_build_object('fromStatus','ACTIVE','revision',2))));
 raise exception 'expected missing revision';
 exception when raise_exception then if sqlerrm not like 'TUX_DEPENDENCY_MISSING:order_revision.%' then raise;end if;end;
 -- A competing same revision with incompatible status exposes exact canonical state.
 begin
 perform private.assert_order_transition_precondition_v1(s,jsonb_build_object('payload',jsonb_build_object('order',jsonb_build_object('id',o),'transition',jsonb_build_object('fromStatus','DONE','revision',1))));
 raise exception 'expected stale canonical revision';
 exception when raise_exception then if sqlerrm<>'TUX_ORDER_STALE_OPERATIONAL_REVISION:ACTIVE:0' then raise;end if;end;
 -- New independent offline sale conflicts with a later real physical correction
 -- to zero. Canonical rollback is atomic. If Owner later genuinely corrects
 -- stock, retrying precisely the same envelope can succeed without duplication.
 r:=public.post_inventory_adjustment_v2(e,s,item,-5000000,'Physical recount QA',null,'sync-adjust-zero',false);
 if r->>'ok' is distinct from 'true' then raise exception 'physical correction %',r;end if;
 ev2:=gen_random_uuid(); mid2:=gen_random_uuid();
 env:=env||jsonb_build_object('eventId',ev2,'idempotencyKey','new-offline-placement','aggregateId',o2);
 env:=jsonb_set(jsonb_set(env,'{payload,order,id}',to_jsonb(o2)),'{payload,inventoryMovements,0,id}',to_jsonb(mid2));
 mut:=jsonb_set(mut,'{0,row}',rowdata||jsonb_build_object('id',o2,'display_order_no',2,'idempotency_key','new-offline-order'));
 mut:=jsonb_set(mut,'{1,row}',(mut#>'{1,row}')||jsonb_build_object('id',line2,'order_id',o2));
 mut:=jsonb_set(mut,'{2,row}',(mut#>'{2,row}')||jsonb_build_object('id',mid2,'order_id',o2,'idempotency_key','new-offline-stock'));
 mut:=jsonb_set(mut,'{3,row}',(mut#>'{3,row}')||jsonb_build_object('id',gen_random_uuid(),'order_id',o2));
 plan:=plan||jsonb_build_object('eventId',ev2,'idempotencyKey','new-offline-placement','mutations',mut);
 begin
 perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('d',64),plan);
 raise exception 'expected canonical stock rejection';
 exception when raise_exception then if sqlerrm<>'TUX_INVENTORY_INSUFFICIENT_STOCK' then raise;end if;end;
 if exists(select 1 from public.orders where id=o2) or exists(select 1 from public.order_items where id=line2)
 or exists(select 1 from public.inventory_movements where id=mid2)
 or exists(select 1 from public.operations_sync_event_receipts where event_id=ev2)
 or (select on_hand_micros from private.inventory_balance_v1(s,item))<>0 then raise exception 'stock conflict left partial data';end if;
 r:=public.post_inventory_adjustment_v2(e,s,item,2000000,'Verified restored stock QA',null,'sync-valid-stock-restoration',false);
 if r->>'ok' is distinct from 'true' then raise exception 'valid restored stock %',r;end if;
 txt:=public.ingest_tux_operations_materialization_v1(a,d,env,repeat('d',64),plan);
 if txt<>'APPLIED' then raise exception 'restored stock apply %',txt;end if;
 txt:=public.ingest_tux_operations_materialization_v1(a,d,env,repeat('d',64),plan);
 if txt<>'REPLAY' then raise exception 'restored stock replay %',txt;end if;
 if (select on_hand_micros from private.inventory_balance_v1(s,item))<>1000000 then raise exception 'exact restored stock quantity failed %',(select on_hand_micros from private.inventory_balance_v1(s,item));end if;
 raise notice 'PASS: canonical insufficient-stock rollback, exact restored-stock replay, no duplicate consumption';
 raise notice 'PASS: historical price/recipe, Admin purchase+adjustment, identical replay, conflicting placement and typed lifecycle dependencies';
end
$test$;
rollback;
