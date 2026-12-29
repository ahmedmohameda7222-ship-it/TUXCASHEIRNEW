-- Disposable PostgreSQL only. Derived from operations-online-payment-on-collection-postgres.sql
-- to exercise the exact real ingestion sequence plus customer receipt privacy.
begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
do $test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); product uuid:=gen_random_uuid();
 method uuid:=gen_random_uuid(); digital uuid:=gen_random_uuid(); cash_account uuid:=gen_random_uuid(); digital_account uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid(); pay2 uuid:=gen_random_uuid();
 ev uuid; rec uuid:=gen_random_uuid(); e2 uuid:=gen_random_uuid();
 second_order uuid:=gen_random_uuid(); second_line uuid:=gen_random_uuid(); second_pay1 uuid:=gen_random_uuid(); second_pay2 uuid:=gen_random_uuid();
 customer uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); receipt jsonb; duplicate_request uuid:=gen_random_uuid(); duplicate_key uuid:=gen_random_uuid(); close_event uuid:=gen_random_uuid(); duplicate_day uuid:=gen_random_uuid(); duplicate_order uuid; duplicate_line uuid:=gen_random_uuid(); duplicate_created timestamptz; search_results jsonb;
 owner uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); tracking jsonb; ready_env jsonb; ready_plan jsonb; done_at timestamptz; intent jsonb; original jsonb; variant text; item_id uuid; pay_id uuid;
 stamp timestamptz:=now()-interval '10 minutes'; item_json jsonb; order_json jsonb; row_data jsonb;
 env jsonb; plan jsonb; snap jsonb; n bigint; bad_env jsonb; bad_plan jsonb; bad_order jsonb;
begin
 insert into public.businesses(id,name) values(b,'Receipt counter QA');
 insert into public.shops(id,name) values(s,'Receipt counter QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(owner,b,'QA Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,owner,s);
 insert into auth.users(id) values(a);
 insert into auth.users(id,email,email_confirmed_at) values
 (customer,'owner@example.invalid',now()),(outsider,'same-phone@example.invalid',now()),(stranger,'unverified@example.invalid',null);
 insert into public.menu_customer_profiles(user_id,name,contact_number) values(customer,'QA Customer','01012345678'),(outsider,'Outsider','01012345678');
 if has_function_privilege('anon','public.read_tux_menu_customer_thermal_receipt_v1(text)','execute')
 or has_function_privilege('service_role','public.read_tux_menu_customer_thermal_receipt_v1(text)','execute')
 or not has_function_privilege('authenticated','public.read_tux_menu_customer_thermal_receipt_v1(text)','execute') then raise exception 'Receipt ACL invalid';end if;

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

 intent:=jsonb_build_object('requestedTotalMinor',94000,'paymentPreference','CASH','paymentAllocations',jsonb_build_array(jsonb_build_object('method','CASH','amountMinor',94000)));
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations,customer_auth_user_id) values(req,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','QA Customer','01012345678','[{}]',94000,94000,intent->'paymentAllocations',customer);
 perform set_config('request.jwt.claim.sub',customer::text,true);
 if public.read_tux_menu_customer_thermal_receipt_v1('ON-1') is not null then raise exception 'Pending request leaked receipt';end if;
 tracking:=public.claim_tux_online_order_request_v3(a,d,req);o:=(tracking->>'processingOrderId')::uuid;
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Counter Burger','unitPriceMinor',94000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null);
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',1,'idempotencyKey',req::text,'source','ONLINE','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker','createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000,'discountMinor',0,'deliveryFeeMinor',0,'totalMinor',94000,'payments','[]'::jsonb,'onlinePaymentIntent',intent,'onlineCustomer',jsonb_build_object('name','QA Customer','normalizedPhone','01012345678'),'onlineOrderNumber',tracking->>'onlineOrderNumber','displayOrderLabel',tracking->>'onlineOrderNumber','lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 row_data:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',1,'idempotency_key',req::text,'source','ONLINE','status','ACTIVE','operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY','items_subtotal_minor',94000,'discount_minor',0,'total_minor',94000,'created_at',stamp,'updated_at',stamp,'configuration_version',1,'operational_revision',0,'snapshot_json',order_json);
 ev:=gen_random_uuid();env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','pending-place','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,'payload',jsonb_build_object('configurationVersion',1,'order',order_json,'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','pending-place','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Counter Burger','unit_price_minor',94000,'quantity',1,'line_position',0,'snapshot_json',item_json))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Pending placement failed';end if;
 perform set_config('request.jwt.claim.sub',customer::text,true);
 receipt:=public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber');
 if public.read_tux_menu_customer_order_tracking_v1(tracking->>'onlineOrderNumber')->>'status' is distinct from 'PREPARING' then raise exception 'Owner tracker did not see acceptance';end if;
 if receipt is null or receipt->>'status'<>'ACTIVE' or receipt#>>'{order,items,0,productName}'<>'Counter Burger'
 or receipt#>>'{order,onlinePaymentIntent,paymentAllocations,0,amountMinor}'<>'94000'
 or receipt#>'{order,payments}'<>'[]'::jsonb or receipt::text ~ 'trackingToken|shopId|businessDayId|idempotencyKey|workerId|requestId|lifecycle' then raise exception 'Pending owner receipt invalid: %',receipt;end if;
 perform set_config('request.jwt.claim.sub',outsider::text,true);
 if public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber') is not null then raise exception 'Same-phone outsider saw receipt';end if;
 perform set_config('request.jwt.claim.sub',stranger::text,true);
 begin perform public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber');raise exception 'Unverified account saw receipt';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',customer::text,true);
 if public.read_tux_menu_customer_thermal_receipt_v1('ON-9223372036854775808') is not null
 or public.read_tux_menu_customer_thermal_receipt_v1('ON-1 OR 1=1') is not null then raise exception 'Malformed reference succeeded';end if;
 if exists(select 1 from public.payments where order_id=o) or exists(select 1 from public.finance_movements where shop_id=s and source_kind='PAYMENT') then raise exception 'Premature tender ledger';end if;
 if exists(select 1 from private.recognized_order_payments_v2 where order_id=o) or (public.finance_day_report_v1(owner,s,bd)->>'grossOrderTotalMinor')::numeric is distinct from 0 then raise exception 'Pending order counted toward revenue';end if;
 begin insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at) values(pay,s,o,1,method,'Cash','CASH',94000,94000,0,stamp);raise exception 'Premature payment accepted';exception when raise_exception then if sqlerrm<>'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_REQUIRED' then raise;end if;end;
 snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
 if snap#>'{snapshot,orders,0,onlinePaymentIntent}' is distinct from intent or snap#>'{snapshot,orders,0,payments}' is distinct from '[]'::jsonb then raise exception 'Pending canonical snapshot incorrect';end if;
 original:=order_json;
 order_json:=jsonb_set(jsonb_set(order_json,'{lifecycle,revision}','1'),'{lifecycle,readyForPickupAt}',to_jsonb(stamp+interval '1 minute'));
 ev:=gen_random_uuid();ready_env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'aggregateType','ORDER','aggregateId',o,'idempotencyKey','pending-ready','eventType','ORDER_READY_FOR_PICKUP','payloadVersion',1,'createdAt',stamp+interval '1 minute','payload',jsonb_build_object('eventType','ORDER_READY_FOR_PICKUP','order',order_json,'transition',jsonb_build_object('at',stamp+interval '1 minute','revision',1,'fromStatus','ACTIVE','toStatus','ACTIVE','workerId',w,'workerName','QA Worker','reason',null,'stockRestored',null,'foodPrepared',null),'inventoryMovements','[]'::jsonb,'deliveryFailedExpense',null));
 ready_plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','pending-ready','eventType','ORDER_READY_FOR_PICKUP','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPDATE','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',o,'shop_id',s,'status','ACTIVE','updated_at',stamp+interval '1 minute','operational_revision',1,'snapshot_json',order_json),'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','incomingRevision',1,'expectedRevision',0,'statusColumn','status','expectedStatus','ACTIVE')),jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns','["id"]'::jsonb,'guard',null,'row',jsonb_build_object('id',ev,'shop_id',s,'business_day_id',bd,'order_id',o,'event_type','READY_FOR_PICKUP','worker_id',w,'worker_name_snapshot','QA Worker','operational_revision',1,'from_status','ACTIVE','to_status','ACTIVE','idempotency_key','pending-ready','created_at',stamp+interval '1 minute'))));
 if public.ingest_tux_operations_materialization_v1(a,d,ready_env,repeat('b',64),ready_plan)<>'APPLIED' then raise exception 'Ready failed';end if;
 if exists(select 1 from public.payments where order_id=o) then raise exception 'Ready posted money';end if;
 if public.read_tux_menu_customer_order_tracking_v1(tracking->>'onlineOrderNumber')->>'status' is distinct from 'READY_FOR_PICKUP' then raise exception 'Owner tracker did not see readiness';end if;
 done_at:=stamp+interval '2 minutes';
 order_json:=jsonb_set(jsonb_set(jsonb_set(order_json,'{status}','"DONE"'),'{lifecycle,revision}','2'),'{lifecycle,doneAt}',to_jsonb(done_at))||jsonb_build_object('onlinePaymentSettlement',jsonb_build_object('settledAt',done_at,'workerId',w),'payments',jsonb_build_array(jsonb_build_object('id',pay,'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),'allocatedMinor',40001,'receivedMinor',50000,'changeMinor',9999),jsonb_build_object('id',pay2,'method',jsonb_build_object('id',digital,'label','InstaPay','logicType','DIGITAL'),'allocatedMinor',53999,'receivedMinor',null,'changeMinor',null)));
 ev:=gen_random_uuid();env:=ready_env||jsonb_build_object('eventId',ev,'eventType','ORDER_MARKED_DONE','idempotencyKey','pending-done','createdAt',done_at);
 env:=jsonb_set(jsonb_set(jsonb_set(env,'{payload,eventType}','"ORDER_MARKED_DONE"'),'{payload,order}',order_json),'{payload,transition}',(ready_env#>'{payload,transition}')||jsonb_build_object('revision',2,'toStatus','DONE','at',done_at));
 plan:=ready_plan||jsonb_build_object('eventId',ev,'eventType','ORDER_MARKED_DONE','idempotencyKey','pending-done');
 plan:=jsonb_set(jsonb_set(jsonb_set(plan,'{mutations,0,row}',(ready_plan#>'{mutations,0,row}')||jsonb_build_object('status','DONE','operational_revision',2,'done_at',done_at,'updated_at',done_at,'snapshot_json',order_json)),'{mutations,0,guard}',(ready_plan#>'{mutations,0,guard}')||jsonb_build_object('incomingRevision',2,'expectedRevision',1)),'{mutations,1,row}',(ready_plan#>'{mutations,1,row}')||jsonb_build_object('id',ev,'event_type','MARKED_DONE','operational_revision',2,'to_status','DONE','idempotency_key','pending-done','created_at',done_at));
 plan:=jsonb_set(plan,'{mutations}',(plan->'mutations')||jsonb_build_array(jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','allocated_minor',40001,'received_minor',50000,'change_minor',9999,'created_at',done_at)),jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',pay2,'shop_id',s,'order_id',o,'part_index',2,'payment_method_id',digital,'payment_method_label_snapshot','InstaPay','logic_type_snapshot','DIGITAL','allocated_minor',53999,'received_minor',null,'change_minor',null,'created_at',done_at))));
 begin perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),jsonb_set(plan,'{mutations}',(plan->'mutations')-3));raise exception 'Partial collection accepted';exception when raise_exception then if sqlerrm<>'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID' then raise;end if;end;
 if (select status from public.orders where id=o)<>'ACTIVE' or exists(select 1 from public.payments where order_id=o) or exists(select 1 from public.finance_movements where shop_id=s and source_kind='PAYMENT') then raise exception 'Partial collection leaked';end if;
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'REPLAY' then raise exception 'Collection apply/replay failed';end if;
 if (select sum(allocated_minor) from public.payments where order_id=o)<>94000 or (select sum(amount_minor) from public.finance_movements where shop_id=s and finance_account_id=cash_account and source_kind='PAYMENT')<>40001 or (select sum(amount_minor) from public.finance_movements where shop_id=s and finance_account_id=digital_account and source_kind='PAYMENT')<>53999 then raise exception 'Actual tender ledger mismatch';end if;
 receipt:=public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber');
 if receipt->>'status'<>'DONE' or receipt#>'{order,onlinePaymentIntent}'<>'null'::jsonb
 or receipt#>>'{order,payments,0,allocatedMinor}'<>'40001' or receipt#>>'{order,payments,1,allocatedMinor}'<>'53999'
 or receipt#>>'{order,payments,0,changeMinor}'<>'9999' then raise exception 'Settled receipt not canonical: %',receipt;end if;
 snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
 if snap#>'{snapshot,orders,0,onlinePaymentIntent}' is distinct from intent or snap#>>'{snapshot,orders,0,status}' is distinct from 'DONE' then raise exception 'Final snapshot incorrect';end if;
 if private.read_tux_online_order_public_status_v1(req)->>'status'<>'COLLECTED' then raise exception 'Tracking not collected';end if;
 if public.read_tux_menu_customer_order_tracking_v1(tracking->>'onlineOrderNumber')->>'status' is distinct from 'COLLECTED' then raise exception 'Owner tracker did not see collection';end if;
 if (select sum(allocated_minor) from private.recognized_order_payments_v2 where order_id=o)<>94000 or (select min(recognized_at) from private.recognized_order_payments_v2 where order_id=o) is distinct from done_at then raise exception 'Recognition date/amount incorrect';end if;
 -- Explicit existing Undo keeps immutable tender but compensates recognition.
 order_json:=jsonb_set(jsonb_set(jsonb_set(order_json,'{status}','"ACTIVE"'),'{lifecycle,revision}','3'),'{lifecycle,doneAt}','null');
 ev:=gen_random_uuid();env:=ready_env||jsonb_build_object('eventId',ev,'eventType','ORDER_DONE_UNDONE','idempotencyKey','pending-undo','createdAt',done_at+interval '1 second');
 env:=jsonb_set(jsonb_set(jsonb_set(env,'{payload,eventType}','"ORDER_DONE_UNDONE"'),'{payload,order}',order_json),'{payload,transition}',(ready_env#>'{payload,transition}')||jsonb_build_object('revision',3,'fromStatus','DONE','toStatus','ACTIVE','at',done_at+interval '1 second'));
 plan:=ready_plan||jsonb_build_object('eventId',ev,'eventType','ORDER_DONE_UNDONE','idempotencyKey','pending-undo');
 plan:=jsonb_set(jsonb_set(jsonb_set(plan,'{mutations,0,row}',(ready_plan#>'{mutations,0,row}')||jsonb_build_object('status','ACTIVE','operational_revision',3,'done_at',null,'updated_at',done_at+interval '1 second','snapshot_json',order_json)),'{mutations,0,guard}',(ready_plan#>'{mutations,0,guard}')||jsonb_build_object('incomingRevision',3,'expectedRevision',2,'expectedStatus','DONE')),'{mutations,1,row}',(ready_plan#>'{mutations,1,row}')||jsonb_build_object('id',ev,'event_type','DONE_UNDONE','operational_revision',3,'from_status','DONE','to_status','ACTIVE','idempotency_key','pending-undo','created_at',done_at+interval '1 second'));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('f',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('f',64),plan)<>'REPLAY' then raise exception 'Undo failed';end if;
 if exists(select 1 from private.recognized_order_payments_v2 where order_id=o) or (select sum(allocated_minor) from public.payments where order_id=o)<>94000 or (select sum(amount_minor) from public.finance_movements where shop_id=s and source_kind in ('PAYMENT','ONLINE_PICKUP_SETTLEMENT'))<>0 then raise exception 'Undo erased receipt or retained recognized money';end if;
 if public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber') is not null then raise exception 'Undone settlement misrepresented';end if;
 if public.read_tux_menu_customer_order_tracking_v1(tracking->>'onlineOrderNumber')->>'status' is distinct from 'READY_FOR_PICKUP' then raise exception 'Owner tracker did not follow undo';end if;
 order_json:=jsonb_set(jsonb_set(jsonb_set(order_json,'{status}','"DONE"'),'{lifecycle,revision}','4'),'{lifecycle,doneAt}',to_jsonb(done_at+interval '2 seconds'));
 ev:=gen_random_uuid();env:=ready_env||jsonb_build_object('eventId',ev,'eventType','ORDER_MARKED_DONE','idempotencyKey','pending-redo','createdAt',done_at+interval '2 seconds');
 env:=jsonb_set(jsonb_set(jsonb_set(env,'{payload,eventType}','"ORDER_MARKED_DONE"'),'{payload,order}',order_json),'{payload,transition}',(ready_env#>'{payload,transition}')||jsonb_build_object('revision',4,'fromStatus','ACTIVE','toStatus','DONE','at',done_at+interval '2 seconds'));
 plan:=ready_plan||jsonb_build_object('eventId',ev,'eventType','ORDER_MARKED_DONE','idempotencyKey','pending-redo');
 plan:=jsonb_set(jsonb_set(jsonb_set(plan,'{mutations,0,row}',(ready_plan#>'{mutations,0,row}')||jsonb_build_object('status','DONE','operational_revision',4,'done_at',done_at+interval '2 seconds','updated_at',done_at+interval '2 seconds','snapshot_json',order_json)),'{mutations,0,guard}',(ready_plan#>'{mutations,0,guard}')||jsonb_build_object('incomingRevision',4,'expectedRevision',3)),'{mutations,1,row}',(ready_plan#>'{mutations,1,row}')||jsonb_build_object('id',ev,'event_type','MARKED_DONE','operational_revision',4,'to_status','DONE','idempotency_key','pending-redo','created_at',done_at+interval '2 seconds'));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('1',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('1',64),plan)<>'REPLAY' then raise exception 'Redo failed';end if;
 if (select count(*) from public.payments where order_id=o)<>2 or (select sum(amount_minor) from public.finance_movements where shop_id=s and source_kind in ('PAYMENT','ONLINE_PICKUP_SETTLEMENT'))<>94000 or (select min(recognized_at) from private.recognized_order_payments_v2 where order_id=o) is distinct from done_at then raise exception 'Redo doubled tender or changed original recognition time';end if;
 if public.read_tux_admin_online_order_numbers_v1(s,array[req],array[o],tracking->>'onlineOrderNumber')#>>'{0,acceptedOrderId}' is distinct from o::text or public.read_tux_admin_online_order_numbers_v1(gen_random_uuid(),array[req],array[o],tracking->>'onlineOrderNumber')<>'[]'::jsonb then raise exception 'Admin reference scope incorrect';end if;

 receipt:=public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber');
 if receipt->>'status'<>'DONE' or jsonb_array_length(receipt#>'{order,payments}')<>2 then raise exception 'Redo receipt missing/doubled';end if;
 -- Close the real settled day and place a new pending request with the same
 -- daily ON-1. Legacy lookup must not choose yesterday's paid receipt for it.
 insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at)
 values(rec,s,bd,w,done_at+interval '3 seconds');
 insert into public.reconciliation_lines(id,shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor)
 values(gen_random_uuid(),s,rec,method,'Cash','CASH',40001,40001,0),(gen_random_uuid(),s,rec,digital,'InstaPay','DIGITAL',53999,53999,0);
 env:=jsonb_build_object('eventId',close_event,'shopId',s,'businessDayId',bd,'aggregateType','BUSINESS_DAY','aggregateId',bd,'idempotencyKey','receipt-daily-close','eventType','BUSINESS_DAY_CLOSED','payloadVersion',1,'payload',jsonb_build_object('eventType','BUSINESS_DAY_CLOSED'),'createdAt',done_at+interval '4 seconds');
 plan:=jsonb_build_object('eventId',close_event,'shopId',s,'idempotencyKey','receipt-daily-close','eventType','BUSINESS_DAY_CLOSED','mutations',jsonb_build_array(jsonb_build_object('table','business_days','mode','UPDATE','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',bd,'shop_id',s,'status','CLOSED','started_at',stamp,'started_by_worker_id',w,'ended_at',done_at+interval '4 seconds','ended_by_worker_id',w,'last_allocated_display_order_no',1),'guard',jsonb_build_object('kind','STATE_RANK','column','status','incomingStatus','CLOSED','rank',jsonb_build_object('OPEN',0,'CLOSED',1)))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('e',64),plan)<>'APPLIED' then raise exception 'Receipt test End Day failed';end if;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations,customer_auth_user_id)
 values(duplicate_request,s,duplicate_key,repeat('a',64),repeat('b',64),'PICKUP','CASH','QA Customer','01012345678','[{}]',94000,94000,intent->'paymentAllocations',customer);
 if public.read_tux_online_order_receipt_v2(duplicate_request,s,duplicate_key,repeat('a',64),customer)->>'orderNumber' is distinct from tracking->>'onlineOrderNumber' then raise exception 'Receipt test duplicate daily reference absent';end if;
 if public.read_tux_menu_customer_thermal_receipt_v1(tracking->>'onlineOrderNumber') is not null then raise exception 'Legacy receipt chose accepted duplicate';end if;
 if public.read_tux_menu_customer_thermal_receipt_v2(duplicate_request) is not null then raise exception 'Pending duplicate leaked paid receipt';end if;
 receipt:=public.read_tux_menu_customer_thermal_receipt_v2(req);
 if receipt->>'requestId'<>req::text or receipt->>'status'<>'DONE'
 or receipt#>>'{order,payments,0,allocatedMinor}'<>'40001'
 or receipt#>>'{order,payments,1,allocatedMinor}'<>'53999' then raise exception 'Exact old paid receipt not preserved';end if;
 -- Accept the new day's ON-1 under a different immutable order ID.
 duplicate_created:=clock_timestamp();
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
 values(duplicate_day,s,'OPEN',duplicate_created,w,0);
 tracking:=public.claim_tux_online_order_request_v3(a,d,duplicate_request);
 duplicate_order:=(tracking->>'processingOrderId')::uuid;
 item_json:=jsonb_set(item_json,'{id}',to_jsonb(duplicate_line));
 order_json:=jsonb_build_object('id',duplicate_order,'shopId',s,'businessDayId',duplicate_day,'displayOrderNo',1,'idempotencyKey',duplicate_request::text,'source','ONLINE','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker','createdAt',duplicate_created,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000,'discountMinor',0,'deliveryFeeMinor',0,'totalMinor',94000,'payments','[]'::jsonb,'onlinePaymentIntent',intent,'onlineCustomer',jsonb_build_object('name','QA Customer','normalizedPhone','01012345678'),'onlineOrderNumber',tracking->>'onlineOrderNumber','displayOrderLabel',tracking->>'onlineOrderNumber','lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 row_data:=jsonb_build_object('id',duplicate_order,'shop_id',s,'business_day_id',duplicate_day,'display_order_no',1,'idempotency_key',duplicate_request::text,'source','ONLINE','status','ACTIVE','operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY','items_subtotal_minor',94000,'discount_minor',0,'total_minor',94000,'created_at',duplicate_created,'updated_at',duplicate_created,'configuration_version',1,'operational_revision',0,'snapshot_json',order_json);
 ev:=gen_random_uuid();env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',duplicate_day,'idempotencyKey','second-daily-place','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',duplicate_order,'createdAt',duplicate_created,'payload',jsonb_build_object('configurationVersion',1,'order',order_json,'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','second-daily-place','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',duplicate_line,'shop_id',s,'order_id',duplicate_order,'product_id',product,'product_name_snapshot','Counter Burger','unit_price_minor',94000,'quantity',1,'line_position',0,'snapshot_json',item_json))));
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('f',64),plan)<>'APPLIED' then raise exception 'Second ON-1 acceptance failed';end if;
 if public.read_tux_menu_customer_thermal_receipt_v2(duplicate_request)->>'status'<>'ACTIVE' or public.read_tux_menu_customer_thermal_receipt_v2(req)->>'status'<>'DONE' then raise exception 'Two accepted receipts not isolated';end if;
 search_results:=public.search_tux_admin_online_order_references_v2(s,'ON-1',null,null,null,null,null,null,2);
 if jsonb_array_length(search_results)<>2 or search_results#>>'{0,acceptedOrderId}'<>duplicate_order::text or search_results#>>'{1,acceptedOrderId}'<>o::text then raise exception 'Exact Admin search did not return both accepted identities: %',search_results;end if;
 if public.search_tux_admin_online_order_references_v2(s,'ON-1',array['DONE'],bd,null,null,null,null,2)#>>'{0,acceptedOrderId}'<>o::text
 or public.search_tux_admin_online_order_references_v2(s,'ON-1',null,null,null,null,duplicate_created,duplicate_order,1)#>>'{0,acceptedOrderId}'<>o::text
 or public.search_tux_admin_online_order_references_v2(gen_random_uuid(),'ON-1',null,null,null,null,null,null,2)<>'[]'::jsonb then raise exception 'Admin exact search filters/cursor/scope failed';end if;
 if has_function_privilege('authenticated','public.search_tux_admin_online_order_references_v2(uuid,text,text[],uuid,timestamptz,timestamptz,timestamptz,uuid,integer)','execute') or
 not has_function_privilege('service_role','public.search_tux_admin_online_order_references_v2(uuid,text,text[],uuid,timestamptz,timestamptz,timestamptz,uuid,integer)','execute') then raise exception 'Admin search ACL invalid';end if;
 if public.read_tux_admin_online_order_numbers_v1(s,null,null,'ON-1') <> '[]'::jsonb or jsonb_array_length(public.read_tux_admin_online_order_numbers_v1(s,array[req,duplicate_request],null,null))<>2 then raise exception 'Admin legacy ambiguity/UUID batches invalid';end if;
 raise notice 'PASS actual accepted two daily ON-1 orders, separate immutable receipt data, Admin exact search/cursor/filter/shop scope';
 perform set_config('request.jwt.claim.sub',outsider::text,true);
 if public.read_tux_menu_customer_thermal_receipt_v2(req) is not null then raise exception 'Same-phone outsider saw UUID receipt';end if;
 raise notice 'PASS: duplicate daily ON-1 pending/settled receipts isolate by immutable UUID, legacy ambiguity withheld';
 raise notice 'PASS: owner-only canonical receipt projection, paid/unpaid, undo/redo and outsider privacy';
end $test$;
rollback;
