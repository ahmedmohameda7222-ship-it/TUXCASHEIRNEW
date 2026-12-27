-- Native Owner review of fulfilled sale after physical count and old day close.
begin;
do $test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
 bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid();
 product uuid:=gen_random_uuid(); item uuid; o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid();
 mid uuid:=gen_random_uuid(); mid2 uuid:=gen_random_uuid(); o2 uuid:=gen_random_uuid(); line2 uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid(); ev2 uuid:=gen_random_uuid();
 stamp timestamptz:=now()-interval '5 minutes'; p jsonb; r jsonb; env jsonb; plan jsonb;
 mut jsonb; rowdata jsonb; ver integer; publish_ver bigint; txt text;
 pm uuid:=gen_random_uuid(); account_id uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid(); staff uuid:=gen_random_uuid();
 count_mid uuid; rec_id uuid:=gen_random_uuid(); rec_line uuid:=gen_random_uuid(); cmd uuid:=gen_random_uuid();
 done_env jsonb; done_plan jsonb; evidence jsonb; before_rec jsonb; allocations jsonb;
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

 insert into public.business_employees(id,business_id,display_name,role,active) values(staff,b,'Admin','ADMIN',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,staff,s);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Cash','CASH',true,true,1);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(account_id,b,s,'CASH','QA Till');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,updated_at) values(b,s,pm,account_id,true,stamp-interval '1 hour');
 r:=public.post_inventory_adjustment_v2(e,s,item,1000000,'Opening QA stock',null,'review-opening',false);
 if r->>'ok'<>'true' then raise exception 'stock %',r;end if;
 r:=public.post_inventory_adjustment_v2(e,s,item,-1000000,'Physical count includes sale',null,'review-count',false);
 if r->>'ok'<>'true' then raise exception 'count %',r;end if;count_mid:=(r->>'movementId')::uuid;
 rowdata:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',1,'idempotency_key','sync-order','source','POS','status','ACTIVE',
 'operator_worker_id',w,'operator_name_snapshot','Worker','order_type_id',ot,'order_type_label_snapshot','Take away','order_type_behavior_snapshot','TAKE_AWAY',
 'items_subtotal_minor',10000,'discount_minor',0,'total_minor',10000,'created_at',stamp,'updated_at',stamp,'configuration_version',ver,'operational_revision',0);
 mut:=jsonb_build_array(
 jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',rowdata,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),
 jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Sync Product','unit_price_minor',10000,'quantity',1,'line_position',0)),
 jsonb_build_object('table','inventory_movements','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',mid,'shop_id',s,'business_day_id',bd,'inventory_item_id',item,'movement_type','ORDER_CONSUMPTION','quantity_delta_micros',-1000000,'reserved_delta_micros',0,'worker_id',w,'order_id',o,'idempotency_key','sync-stock','source_kind','OPERATIONS','created_at',stamp)));
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','sync-placement','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,
 'payload',jsonb_build_object('configurationVersion',ver,'order',jsonb_build_object('id',o,'source','POS','status','ACTIVE','displayOrderNo',1,'totalMinor',10000,'createdAt',stamp,'items',jsonb_build_array(jsonb_build_object('productId',product,'unitPriceMinor',10000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb))),
 'inventoryMovements',jsonb_build_array(jsonb_build_object('id',mid,'shopId',s,'businessDayId',bd,'itemId',item,'movementType','ORDER_CONSUMPTION','quantityDeltaMicros',-1000000,'reservedDeltaMicros',0,'compensatesMovementId',null,'workerId',w,'idempotencyKey','sync-stock','createdAt',stamp))));
 mut:=mut||jsonb_build_array(jsonb_build_object('table','payments','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',pm,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','allocated_minor',10000,'received_minor',10000,'change_minor',0,'created_at',stamp)));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','sync-placement','mutations',mut);

 begin
  perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan);raise exception 'Expected real shortage';
 exception when raise_exception then if sqlerrm<>'TUX_INVENTORY_INSUFFICIENT_STOCK' then raise;end if;end;
 r:=public.record_tux_operations_offline_conflict_v1(a,d,env,repeat('a',64),plan,'STOCK_SHORTAGE');
 if r->>'ok'<>'true' then raise exception 'record %',r;end if;
 done_env:=jsonb_build_object('eventId',ev2,'shopId',s,'businessDayId',bd,'idempotencyKey','review-done','eventType','ORDER_MARKED_DONE','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp+interval '1 minute',
 'payload',jsonb_build_object('order',jsonb_build_object('id',o,'source','POS','status','DONE','totalMinor',10000,'displayOrderNo',1,'createdAt',stamp),
 'transition',jsonb_build_object('fromStatus','ACTIVE','toStatus','DONE','revision',1,'at',stamp+interval '1 minute'),'inventoryMovements','[]'::jsonb,'deliveryFailedExpense',null));
 done_plan:=jsonb_build_object('eventId',ev2,'shopId',s,'idempotencyKey','review-done','eventType','ORDER_MARKED_DONE','mutations',jsonb_build_array(
 jsonb_build_object('table','orders','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',o,'shop_id',s,'status','DONE','operational_revision',1,'done_at',stamp+interval '1 minute','updated_at',stamp+interval '1 minute'),'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','statusColumn','status','incomingRevision',1,'expectedRevision',0,'expectedStatus','ACTIVE')),
 jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',ev2,'shop_id',s,'business_day_id',bd,'order_id',o,'event_type','MARKED_DONE','worker_id',w,'worker_name_snapshot','Worker','from_status','ACTIVE','to_status','DONE','operational_revision',1,'idempotency_key','review-done','created_at',stamp+interval '1 minute'))));
 evidence:=jsonb_build_array(jsonb_build_object('envelope',env,'plan',plan,'payloadSha256',repeat('a',64)),jsonb_build_object('envelope',done_env,'plan',done_plan,'payloadSha256',repeat('b',64)));
 r:=public.report_tux_operations_offline_conflict_v1(a,d,ev,evidence);
 if r->>'status'<>'UNRESOLVED' then raise exception 'report %',r;end if;
 insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at) values(rec_id,s,bd,w,now());
 insert into public.reconciliation_lines(id,shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor,variance_reason)
 values(rec_line,s,rec_id,pm,'Cash','CASH',0,10000,10000,'Offline sale pending review');
 select to_jsonb(l) into before_rec from public.reconciliation_lines l where id=rec_line;
 update public.business_days set status='CLOSED',ended_at=now(),ended_by_worker_id=w where id=bd;
 r:=public.read_admin_offline_conflicts_v1(e,s);
 if r#>>'{conflicts,0,localStatus}'<>'DONE' or r#>>'{conflicts,0,dayClosed}'<>'true'
 or (r#>>'{conflicts,0,inventoryRequirements,0,candidates,0,movementId}') is distinct from count_mid::text then raise exception 'owner read %',r;end if;
 allocations:=jsonb_build_array(jsonb_build_object('movementId',count_mid,'quantityMicros',1000000));
 r:=public.resolve_admin_offline_conflict_v1(staff,s,ev,gen_random_uuid(),'CONFIRM_LOCAL_SALE_FROM_COUNT','Wrong actor',allocations,1);
 if r->>'code'<>'permission_forbidden' then raise exception 'staff resolution %',r;end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev,gen_random_uuid(),'CONFIRM_LOCAL_SALE','No fictitious stock','[]',1);
 if r->>'code'<>'stock_reconciliation_required' or exists(select 1 from public.orders where id=o) then raise exception 'unsafe direct resolution %',r;end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev,gen_random_uuid(),'CONFIRM_LOCAL_SALE_FROM_COUNT','Wrong amount',jsonb_build_array(jsonb_build_object('movementId',count_mid,'quantityMicros',1000001)),1);
 if r->>'code'<>'count_allocation_conflict' then raise exception 'count overflow %',r;end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev,gen_random_uuid(),'CONFIRM_LOCAL_SALE_FROM_COUNT','Stale review',allocations,0);
 if r->>'code'<>'evidence_changed' then raise exception 'stale owner evidence accepted %',r;end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev,cmd,'CONFIRM_LOCAL_SALE_FROM_COUNT','Verified physical count includes sale and exact cash',allocations,1);
 if r->>'ok'<>'true' then raise exception 'owner resolution %',r;end if;
 if (select on_hand_micros from private.inventory_balance_v1(s,item))<>0 or (select total_minor from public.orders where id=o)<>10000
 or (select status from public.orders where id=o)<>'DONE'
 or (select sum(amount_minor) from public.finance_movements where shop_id=s and source_kind='PAYMENT')<>10000
 or (select count(*) from public.operations_sync_event_receipts where shop_id=s)<>2
 or (select to_jsonb(l) from public.reconciliation_lines l where id=rec_line)<>before_rec
 or (select total_minor from private.operations_offline_day_adjustments where conflict_id=ev)<>10000
 then raise exception 'resolution changed physical stock/close or duplicated cash/order';end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev,cmd,'CONFIRM_LOCAL_SALE_FROM_COUNT','Verified physical count includes sale and exact cash',allocations,1);
 if r->>'idempotentReplay'<>'true' then raise exception 'owner replay %',r;end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev,cmd,'CONFIRM_LOCAL_SALE_FROM_COUNT','Changed evidence',allocations,1);
 if r->>'code'<>'command_id_conflict' then raise exception 'different owner command replay %',r;end if;
 r:=public.report_tux_operations_offline_conflict_v1(a,d,ev,evidence);
 if r->>'status'<>'RESOLVED' or r#>>'{events,0,accepted}'<>'true' or r#>>'{events,1,accepted}'<>'true' then raise exception 'terminal resolution receipt %',r;end if;
 -- Actual day adjustment read shares the original immutable business-day identity.
 r:=public.read_admin_offline_day_adjustments_for_days_v1(e,s,array[bd]);
 if r->>'ok'<>'true' or r#>>array['byDay',bd::text,'0','totalMinor']<>'10000'
 or r#>>array['byDay',bd::text,'0','orderId']<>o::text then raise exception 'batch day adjustment %',r;end if;
 -- Later local action at the same revision differs from canonical DONE.
 -- The owner confirms canonical actual outcome; this must not manufacture a receipt.
 ev2:=gen_random_uuid();cmd:=gen_random_uuid();
 done_env:=jsonb_set(done_env||jsonb_build_object('eventId',ev2,'idempotencyKey','stale-cancel','eventType','ORDER_CANCELLED'),'{payload,order,status}','"CANCELLED"');
 done_env:=jsonb_set(done_env,'{payload,transition,toStatus}','"CANCELLED"');
 done_plan:=done_plan||jsonb_build_object('eventId',ev2,'idempotencyKey','stale-cancel','eventType','ORDER_CANCELLED');
 begin
  perform public.ingest_tux_operations_materialization_v1(a,d,done_env,repeat('c',64),done_plan);raise exception 'Expected stale lifecycle';
 exception when raise_exception then if sqlerrm<>'TUX_ORDER_STALE_OPERATIONAL_REVISION:DONE:1' then raise;end if;end;
 r:=public.record_tux_operations_offline_conflict_v1(a,d,done_env,repeat('c',64),done_plan,'LIFECYCLE_CONFLICT');
 evidence:=jsonb_build_array(jsonb_build_object('envelope',done_env,'plan',done_plan,'payloadSha256',repeat('c',64)));
 r:=public.report_tux_operations_offline_conflict_v1(a,d,ev2,evidence);
 if r->>'status'<>'UNRESOLVED' then raise exception 'stale event report %',r;end if;
 r:=public.resolve_admin_offline_conflict_v1(e,s,ev2,cmd,'CONFIRM_CANONICAL','Verified cash sale and fulfilled order; local cancellation was not acted upon','[]',1);
 if r->>'ok'<>'true' then raise exception 'canonical owner resolution %',r;end if;
 r:=public.report_tux_operations_offline_conflict_v1(a,d,ev2,evidence);
 if r->>'status'<>'RESOLVED' or r#>>'{events,0,accepted}'<>'false' or r#>>'{canonicalResolution,status}'<>'DONE'
 or r#>>'{canonicalResolution,revision}'<>'1' or exists(select 1 from public.operations_sync_event_receipts where event_id=ev2)
 or (select total_minor from public.orders where id=o)<>10000 or (select sum(amount_minor) from public.finance_movements where shop_id=s and source_kind='PAYMENT')<>10000
 then raise exception 'canonical resolution fabricated a receipt or changed financial facts %',r;end if;
 raise notice 'PASS owner reviewed canonical lifecycle, explicit resolution never fabricated delivery receipt; same-statement late adjustment read';
 raise notice 'PASS owner-only exact count reclassification, zero net stock, original sale ID, old closed reconciliation unchanged, one monetary recognition, exact event replay and command idempotency';
end
$test$;
rollback;
