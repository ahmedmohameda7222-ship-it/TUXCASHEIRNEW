-- Disposable PostgreSQL only. Real ingestion sequence and exact snapshot.
begin;
do $test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); product uuid:=gen_random_uuid();
 method uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
 ev uuid; rec uuid:=gen_random_uuid(); e2 uuid:=gen_random_uuid();
 stamp timestamptz:=now()-interval '10 minutes'; item_json jsonb; order_json jsonb; row_data jsonb;
 env jsonb; plan jsonb; snap jsonb; n bigint; bad_env jsonb; bad_plan jsonb; bad_order jsonb; extra uuid:=gen_random_uuid(); scenario record; cv int; q int; amount int; config jsonb; bad_cases int:=0; backing uuid:=gen_random_uuid();
begin
 insert into public.businesses(id,name) values(b,'Receipt counter QA');
 insert into public.shops(id,name) values(s,'Receipt counter QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Counter QA device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',stamp,w,0);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
 insert into public.menu_categories(id,shop_id,slug,name,sort_order,active) values(cat,s,'counter','Counter',0,true);
 insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
 values(product,s,cat,'counter-burger','Counter Burger',94000,'TUX',true,false,false,0,false), (backing,s,cat,'backing-extra','Legacy Extra',1000,null,true,false,false,1,false);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
 insert into public.modifiers(id,shop_id,name,price_minor,active,sort_order) values(extra,s,'Extra',1000,false,0);
 for scenario in select * from (values (1,true,2,true),(2,true,2,false),(3,true,1,true),(4,false,2,true),(5,true,2,true),(6,true,2,true),(7,true,2,true),(8,true,2,true),(9,true,2,true),(10,true,null,true),(11,true,2,true),(12,false,2,true)) as c(version,enabled,maximum,linked) loop
   config:=jsonb_build_object('snapshot',jsonb_build_object('products',jsonb_build_array(jsonb_build_object('id',product,'isCombo',false),jsonb_build_object('id',backing,'isCombo',false)),'modifiers',jsonb_build_array(jsonb_build_object('id',extra,'active',scenario.enabled,'priceMinor',1000,'standaloneProductId',null)),'productModifierLinks',case when scenario.linked then jsonb_build_array(jsonb_build_object('productId',product,'modifierId',extra,'maxQuantity',scenario.maximum)) else '[]'::jsonb end,'comboBeverageOptions','[]'::jsonb,'recipeLines','[]'::jsonb));
   config:=case scenario.version
     when 5 then jsonb_set(config,'{snapshot,modifiers,0,active}','"true"'::jsonb)
     when 6 then config #- '{snapshot,modifiers,0,active}'
     when 7 then jsonb_set(config,'{snapshot,productModifierLinks,0,maxQuantity}','"2"'::jsonb)
     when 8 then config #- '{snapshot,productModifierLinks,0,maxQuantity}'
     when 9 then jsonb_set(config,'{snapshot,productModifierLinks,0,maxQuantity}','1.5'::jsonb)
     when 11 then jsonb_set(config,'{snapshot,modifiers,0,standaloneProductId}',to_jsonb(backing))
     else config end;
   insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,scenario.version,config);
 end loop;
 -- version 1 valid historical order; latest remote version 12 deactivates the extra.
 for scenario in select * from (values
   (1,2,true,false),(2,2,false,false),(3,2,false,false),(4,2,false,false),
   (1,3,false,false),(5,2,false,false),(6,2,false,false),(7,2,false,false),
   (8,4,true,false),(9,2,false,false),(10,4,true,false),(11,2,true,false),
   (1,1,false,true)
 ) as t(version,quantity,should_apply,duplicate_modifier) loop
 cv:=scenario.version;q:=scenario.quantity;
 amount:=1000*q*case when scenario.duplicate_modifier then 2 else 1 end;
 o:=gen_random_uuid();line:=gen_random_uuid();pay:=gen_random_uuid();ev:=gen_random_uuid();
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Counter Burger','unitPriceMinor',94000,'quantity',1,'modifiers',jsonb_build_array(jsonb_build_object('modifierId',extra,'label','Extra','unitPriceMinor',1000,'quantity',q)),'comboBeverages','[]'::jsonb,'itemNote',null);
 if scenario.duplicate_modifier then
   item_json:=jsonb_set(item_json,'{modifiers}',item_json->'modifiers'||item_json->'modifiers');
 end if;
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',(select last_allocated_display_order_no+1 from public.business_days where id=bd),
  'idempotencyKey',o::text,'source','POS','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker',
  'createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),
  'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000+amount,'discountMinor',0,'deliveryFeeMinor',0,
  'totalMinor',94000+amount,'payments',jsonb_build_array(jsonb_build_object('id',pay,'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),'allocatedMinor',94000+amount,'receivedMinor',100000,'changeMinor',6000-amount)),
  'lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 row_data:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',(select last_allocated_display_order_no+1 from public.business_days where id=bd),'idempotency_key',o::text,'source','POS','status','ACTIVE',
  'operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY',
  'items_subtotal_minor',94000+amount,'discount_minor',0,'total_minor',94000+amount,'created_at',stamp,'updated_at',stamp,'configuration_version',cv,'operational_revision',0,'snapshot_json',order_json);
 ev:=gen_random_uuid();
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey',ev::text,'eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,
   'payload',jsonb_build_object('configurationVersion',cv,'order',order_json,'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey',ev::text,'mutations',jsonb_build_array(
  jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),
  jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Counter Burger','unit_price_minor',94000,'quantity',1,'line_position',0,'snapshot_json',item_json)),
  jsonb_build_object('table','order_item_modifiers','mode','UPSERT','conflictColumns',jsonb_build_array('order_item_id','position'),'row',jsonb_build_object('id',null,'shop_id',s,'order_item_id',line,'modifier_id',extra,'modifier_label_snapshot','Extra','unit_price_minor',1000,'quantity',q,'position',0)),
  jsonb_build_object('table','payments','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','allocated_minor',94000+amount,'received_minor',100000,'change_minor',6000-amount,'created_at',stamp))));
 if scenario.duplicate_modifier then
   plan:=jsonb_set(plan,'{mutations}',plan->'mutations'||jsonb_build_array(
     jsonb_build_object('table','order_item_modifiers','mode','UPSERT','conflictColumns',jsonb_build_array('order_item_id','position'),'row',jsonb_build_object('id',null,'shop_id',s,'order_item_id',line,'modifier_id',extra,'modifier_label_snapshot','Extra','unit_price_minor',1000,'quantity',q,'position',1))
   ));
 end if;
 begin
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Placement not applied/replayed';end if;
 if not exists(select 1 from public.order_item_modifiers where order_item_id=line and modifier_id=extra and quantity=q) then raise exception 'Expected extra row absent';end if;
 if scenario.should_apply then raise notice 'PASS historical valid v% q% accepted/replay, current v12 inactive (historical snapshot retained)',cv,q;
 else
   raise notice 'PASS RED invalid v% q% actually persisted by backend',cv,q;
   raise exception 'QA_ROLLBACK_INVALID_ACCEPTED';
 end if;
 exception when others then
   if scenario.should_apply then raise;end if;
   if sqlerrm='QA_ROLLBACK_INVALID_ACCEPTED' then bad_cases:=bad_cases+1;
   elsif sqlerrm='TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH' then raise notice 'PASS invalid v% q% duplicate=% rejected atomically',cv,q,scenario.duplicate_modifier;
   else raise;end if;
 end;
 if not scenario.should_apply and (exists(select 1 from public.orders where id=o) or exists(select 1 from public.operations_sync_event_receipts where event_id=ev)) then raise exception 'invalid placement partially persisted';end if;
 end loop;
 if bad_cases>0 then raise exception 'Backend historical modifier constraints violated in % case(s)',bad_cases;end if;
end
$test$;
rollback;
