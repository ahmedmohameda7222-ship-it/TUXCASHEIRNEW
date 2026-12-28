-- Disposable PostgreSQL only. Real ingestion sequence and exact snapshot.
begin;
do $test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); product uuid:=gen_random_uuid();
 method uuid:=gen_random_uuid(); digital uuid:=gen_random_uuid(); cash_account uuid:=gen_random_uuid(); digital_account uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid(); pay2 uuid:=gen_random_uuid();
 ev uuid; rec uuid:=gen_random_uuid(); e2 uuid:=gen_random_uuid();
 second_order uuid:=gen_random_uuid(); second_line uuid:=gen_random_uuid(); second_pay1 uuid:=gen_random_uuid(); second_pay2 uuid:=gen_random_uuid();
 variant text; item_id uuid; pay_id uuid;
 stamp timestamptz:=now()-interval '10 minutes'; item_json jsonb; order_json jsonb; row_data jsonb;
 env jsonb; plan jsonb; snap jsonb; n bigint; bad_env jsonb; bad_plan jsonb; bad_order jsonb;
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
 values(product,s,cat,'counter-burger','Counter Burger',94000,'TUX',true,false,false,0,false);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0),(digital,s,'InstaPay','DIGITAL',true,true,1);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(cash_account,b,s,'CASH','QA cash'),(digital_account,b,s,'WALLET','QA wallet');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,created_at,updated_at)
 values(b,s,method,cash_account,true,stamp-interval '1 minute',stamp-interval '1 minute'),
 (b,s,digital,digital_account,true,stamp-interval '1 minute',stamp-interval '1 minute');
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,1,jsonb_build_object('snapshot',jsonb_build_object(
   'products',jsonb_build_array(jsonb_build_object('id',product,'isCombo',false)),'modifiers','[]'::jsonb,
   'productModifierLinks','[]'::jsonb,'comboBeverageOptions','[]'::jsonb,'recipeLines','[]'::jsonb)));
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Counter Burger','unitPriceMinor',94000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null);
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',1,
  'idempotencyKey','counter-order','source','POS','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker',
  'createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),
  'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000,'discountMinor',0,'deliveryFeeMinor',0,
  'totalMinor',94000,'payments',jsonb_build_array(jsonb_build_object('id',pay,'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),'allocatedMinor',40001,'receivedMinor',50000,'changeMinor',9999),jsonb_build_object('id',pay2,'method',jsonb_build_object('id',digital,'label','InstaPay','logicType','DIGITAL'),'allocatedMinor',53999,'receivedMinor',null,'changeMinor',null)),
  'lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 row_data:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',1,'idempotency_key','counter-order','source','POS','status','ACTIVE',
  'operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY',
  'items_subtotal_minor',94000,'discount_minor',0,'total_minor',94000,'created_at',stamp,'updated_at',stamp,'configuration_version',1,'operational_revision',0,'snapshot_json',order_json);
 ev:=gen_random_uuid();
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','counter-place','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,
   'payload',jsonb_build_object('configurationVersion',1,'order',order_json,'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','counter-place','mutations',jsonb_build_array(
  jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),
  jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Counter Burger','unit_price_minor',94000,'quantity',1,'line_position',0,'snapshot_json',item_json)),
  jsonb_build_object('table','payments','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','allocated_minor',40001,'received_minor',50000,'change_minor',9999,'created_at',stamp)),
  jsonb_build_object('table','payments','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',pay2,'shop_id',s,'order_id',o,'part_index',2,'payment_method_id',digital,'payment_method_label_snapshot','InstaPay','logic_type_snapshot','DIGITAL','allocated_minor',53999,'received_minor',null,'change_minor',null,'created_at',stamp))));
 -- A split checkout restored with a repeated payment ID must not collapse
 -- two tender legs into one relational row while booking the first SALE.
 bad_order:=jsonb_set(order_json,'{payments,1}',(order_json#>'{payments,1}')||jsonb_build_object('id',pay,'method',order_json#>'{payments,0,method}','receivedMinor',54000,'changeMinor',1));
 bad_env:=jsonb_set(env,'{payload,order}',bad_order);
 bad_plan:=jsonb_set(jsonb_set(plan,'{mutations,0,row,snapshot_json}',bad_order),'{mutations,3,row}',(plan#>'{mutations,3,row}')||jsonb_build_object('id',pay,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','received_minor',54000,'change_minor',1));
 begin
   if public.ingest_tux_operations_materialization_v1(a,d,bad_env,repeat('e',64),bad_plan)<>'APPLIED' then raise exception 'Unexpected duplicate split outcome';end if;
   if (select count(*) from public.payments where order_id=o)<>1 or
      (select sum(allocated_minor) from public.payments where order_id=o)<>53999 or
      (select sum(amount_minor) from public.finance_movements where source_kind='PAYMENT' and source_id=pay::text)<>40001 then
     raise exception 'Unexpected duplicate tender evidence';
   end if;
   raise exception 'RED duplicate split ID collapsed payment rows and diverged from SALE ledger';
 exception when raise_exception then
   if sqlerrm<>'TUX_SYNC_ORDER_PAYMENT_FACT_IMMUTABLE' then raise; end if;
 end;
 if exists(select 1 from public.orders where id=o) or exists(select 1 from public.payments where id in(pay,pay2))
   or exists(select 1 from public.finance_movements where source_kind='PAYMENT' and source_id in(pay::text,pay2::text))
   or exists(select 1 from public.operations_sync_event_receipts where event_id=ev)
   or (select last_allocated_display_order_no from public.business_days where id=bd)<>0 then
    raise exception 'Rejected duplicate payments partly committed';
 end if;
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Placement not applied/replayed';end if;
 -- Distinct checkout/event IDs must never reuse another order's item or
 -- payment identity. A same-method split is deliberately prohibited by the
 -- existing unique (order_id,payment_method_id) constraint.
 foreach variant in array array['item','payment','same_method_distinct_ids'] loop
   item_id:=case when variant='item' then line else second_line end;
   pay_id:=case when variant='payment' then pay else second_pay1 end;
   bad_order:=order_json||jsonb_build_object('id',second_order,'displayOrderNo',2,'idempotencyKey','second-order');
   bad_order:=jsonb_set(jsonb_set(jsonb_set(bad_order,'{items,0,id}',to_jsonb(item_id)),'{payments,0,id}',to_jsonb(pay_id)),'{payments,1,id}',to_jsonb(second_pay2));
   bad_env:=jsonb_set(env||jsonb_build_object('eventId',e2,'idempotencyKey','second-placement','aggregateId',second_order),'{payload,order}',bad_order);
   bad_plan:=plan||jsonb_build_object('eventId',e2,'idempotencyKey','second-placement');
   bad_plan:=jsonb_set(bad_plan,'{mutations,0,row}',(plan#>'{mutations,0,row}')||jsonb_build_object('id',second_order,'display_order_no',2,'idempotency_key','second-order','snapshot_json',bad_order));
   bad_plan:=jsonb_set(bad_plan,'{mutations,1,row}',(plan#>'{mutations,1,row}')||jsonb_build_object('id',item_id,'order_id',second_order,'snapshot_json',bad_order#>'{items,0}'));
   bad_plan:=jsonb_set(bad_plan,'{mutations,2,row}',(plan#>'{mutations,2,row}')||jsonb_build_object('id',pay_id,'order_id',second_order));
   bad_plan:=jsonb_set(bad_plan,'{mutations,3,row}',(plan#>'{mutations,3,row}')||jsonb_build_object('id',second_pay2,'order_id',second_order));
   if variant='same_method_distinct_ids' then
     bad_order:=jsonb_set(bad_order,'{payments,1}',(bad_order#>'{payments,1}')||jsonb_build_object('method',bad_order#>'{payments,0,method}','receivedMinor',54000,'changeMinor',1));
     bad_env:=jsonb_set(bad_env,'{payload,order}',bad_order);
     bad_plan:=jsonb_set(bad_plan,'{mutations,0,row,snapshot_json}',bad_order);
     bad_plan:=jsonb_set(bad_plan,'{mutations,3,row}',(bad_plan#>'{mutations,3,row}')||jsonb_build_object('payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','received_minor',54000,'change_minor',1));
   end if;
   begin
     if public.ingest_tux_operations_materialization_v1(a,d,bad_env,repeat('f',64),bad_plan)<>'APPLIED' then raise exception 'Unexpected distinct placement status';end if;
     raise exception 'RED distinct placement reused immutable identity or duplicate method';
   exception when unique_violation then
     if variant<>'same_method_distinct_ids' or sqlerrm not like '%payments_order_id_payment_method_id_key%' then raise;end if;
   when raise_exception or check_violation then
     if (variant='item' and sqlerrm<>'TUX_SYNC_ORDER_ITEM_FACT_IMMUTABLE')
       or (variant='payment' and sqlerrm not in ('TUX_SYNC_ORDER_PAYMENT_FACT_IMMUTABLE','TUX_ADMIN_PAYMENT_POLICY_SNAPSHOT_IMMUTABLE'))
       or variant='same_method_distinct_ids' then raise;end if;
   end;
   if exists(select 1 from public.orders where id=second_order) or exists(select 1 from public.operations_sync_event_receipts where event_id=e2)
      or (select order_id from public.order_items where id=line) is distinct from o or
      (select order_id from public.payments where id=pay) is distinct from o or
      (select last_allocated_display_order_no from public.business_days where id=bd)<>1 then
     raise exception 'Distinct receipt trial mutated original or left partial writes';
   end if;
 end loop;
 if (select count(*) from public.payments where order_id=o)<>2
   or (select sum(allocated_minor) from public.payments where order_id=o)<>94000
   or (select sum(amount_minor) from public.finance_movements where source_kind='PAYMENT' and source_id=pay::text and finance_account_id=cash_account)<>40001
   or (select sum(amount_minor) from public.finance_movements where source_kind='PAYMENT' and source_id=pay2::text and finance_account_id=digital_account)<>53999 then
   raise exception 'Valid distinct Cash/InstaPay split ledger mismatch';
 end if;
 -- Exactly the production failure: counter used to stay zero after placement.
 if (select last_allocated_display_order_no from public.business_days where id=bd)<>1 then raise exception 'RED: accepted receipt fails to advance canonical counter';end if;
 -- Stale OPEN state cannot erase accepted receipt number.
 update public.business_days set last_allocated_display_order_no=0 where id=bd;
 if (select last_allocated_display_order_no from public.business_days where id=bd)<>1 then raise exception 'Stale day lowered canonical counter'; end if;

 order_json:=order_json||jsonb_build_object('status','DONE','lifecycle',jsonb_build_object('revision',1,'doneAt',stamp+interval '1 minute','cancellation',null,'returned',null));
 ev:=gen_random_uuid();
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','counter-done','eventType','ORDER_MARKED_DONE','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp+interval '1 minute',
  'payload',jsonb_build_object('order',order_json,'transition',jsonb_build_object('revision',1,'fromStatus','ACTIVE','toStatus','DONE','at',stamp+interval '1 minute'),'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','counter-done','eventType','ORDER_MARKED_DONE','mutations',jsonb_build_array(
   jsonb_build_object('table','orders','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',o,'shop_id',s,'status','DONE','operational_revision',1,'done_at',stamp+interval '1 minute','updated_at',stamp+interval '1 minute','snapshot_json',order_json),
     'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','expectedRevision',0,'incomingRevision',1,'statusColumn','status','expectedStatus','ACTIVE'))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan)<>'REPLAY' then raise exception 'Completion not applied/replayed';end if;
 snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
 if snap#>>'{openDay,lastAllocatedDisplayOrderNo}' is distinct from '1' or snap#>>'{snapshot,orders,0,status}' is distinct from 'DONE'
    or snap#>>'{snapshot,orders,0,totalMinor}' is distinct from '94000' then raise exception 'Counter snapshot recovery mismatch %',snap;end if;

 ev:=gen_random_uuid();
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'aggregateType','RECONCILIATION','aggregateId',rec,'idempotencyKey','counter-recon','eventType','RECONCILIATION_RECORDED','payloadVersion',1,'payload',jsonb_build_object('eventType','RECONCILIATION_RECORDED'),'createdAt',stamp+interval '2 minutes');
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','counter-recon','eventType','RECONCILIATION_RECORDED','mutations',jsonb_build_array(
  jsonb_build_object('table','reconciliations','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',rec,'shop_id',s,'business_day_id',bd,'created_by_worker_id',w,'created_at',stamp+interval '2 minutes')),
  jsonb_build_object('table','reconciliation_lines','mode','UPSERT','conflictColumns',jsonb_build_array('reconciliation_id','payment_method_id'),'row',jsonb_build_object('id',null,'shop_id',s,'reconciliation_id',rec,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','expected_minor',40001,'actual_minor',40001,'difference_minor',0)),
  jsonb_build_object('table','reconciliation_lines','mode','UPSERT','conflictColumns',jsonb_build_array('reconciliation_id','payment_method_id'),'row',jsonb_build_object('id',null,'shop_id',s,'reconciliation_id',rec,'payment_method_id',digital,'payment_method_label_snapshot','InstaPay','logic_type_snapshot','DIGITAL','expected_minor',53999,'actual_minor',53999,'difference_minor',0))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'APPLIED' then raise exception 'Reconciliation not applied';end if;
 ev:=gen_random_uuid();
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'aggregateType','BUSINESS_DAY','aggregateId',bd,'idempotencyKey','counter-close','eventType','BUSINESS_DAY_CLOSED','payloadVersion',1,'payload',jsonb_build_object('eventType','BUSINESS_DAY_CLOSED'),'createdAt',stamp+interval '3 minutes');
 row_data:=jsonb_build_object('id',bd,'shop_id',s,'status','CLOSED','started_at',stamp,'started_by_worker_id',w,'ended_at',stamp+interval '3 minutes','ended_by_worker_id',w,'last_allocated_display_order_no',1);
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','counter-close','eventType','BUSINESS_DAY_CLOSED','mutations',jsonb_build_array(jsonb_build_object('table','business_days','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','STATE_RANK','column','status','incomingStatus','CLOSED','rank',jsonb_build_object('OPEN',0,'CLOSED',1)))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('d',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('d',64),plan)<>'REPLAY' then raise exception 'End Day not applied/replayed'; end if;
 if not exists(select 1 from public.business_days where id=bd and status='CLOSED' and last_allocated_display_order_no=1) then raise exception 'Close failed';end if;
 snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
 if snap->>'localDayStatus' is distinct from 'CLOSED' or snap->'openDayId' is distinct from 'null'::jsonb then raise exception 'Closed snapshot mismatch';end if;
 raise notice 'PASS duplicate/reused receipt parts rejected atomically; valid mixed split ledger exact; existing same-method duplicate policy preserved => End Day';
end
$test$;
rollback;
