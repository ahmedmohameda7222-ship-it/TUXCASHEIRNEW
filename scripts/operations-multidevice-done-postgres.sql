-- Staged secondary first collection, disposable native PostgreSQL only.
begin;
do $test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); cat uuid:=gen_random_uuid(); product uuid:=gen_random_uuid();
 method uuid:=gen_random_uuid(); digital uuid:=gen_random_uuid(); cash_account uuid:=gen_random_uuid(); digital_account uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); line uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid(); pay2 uuid:=gen_random_uuid();
 ev uuid; rec uuid:=gen_random_uuid(); e2 uuid:=gen_random_uuid();
 second_order uuid:=gen_random_uuid(); second_line uuid:=gen_random_uuid(); second_pay1 uuid:=gen_random_uuid(); second_pay2 uuid:=gen_random_uuid();
 owner uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); tracking jsonb; ready_env jsonb; ready_plan jsonb; done_at timestamptz; intent jsonb; original jsonb; variant text; item_id uuid; pay_id uuid;
 stamp timestamptz:=now()-interval '10 minutes'; item_json jsonb; order_json jsonb; row_data jsonb;
 env jsonb; plan jsonb; snap jsonb; n bigint; bad_env jsonb; bad_plan jsonb; bad_order jsonb; phone_auth uuid:=gen_random_uuid(); phone uuid:=gen_random_uuid(); presence uuid:=gen_random_uuid(); cmd uuid:=gen_random_uuid(); epoch bigint; ack jsonb; seal uuid:=gen_random_uuid(); fence uuid:=gen_random_uuid(); v_draft_id uuid:=gen_random_uuid(); digest text; preview jsonb; counts jsonb; close_id uuid:=gen_random_uuid(); closed jsonb; next_day uuid:=gen_random_uuid(); renewed uuid:=gen_random_uuid(); original_session uuid; unrelated_worker uuid:=gen_random_uuid(); pos_draft uuid:=gen_random_uuid(); pos_command uuid:=gen_random_uuid(); pos_presence uuid:=gen_random_uuid(); pos_projection jsonb; pos_input jsonb; next_epoch bigint; abandoned uuid:=gen_random_uuid(); negative_draft uuid:=gen_random_uuid(); negative_command uuid:=gen_random_uuid(); negative_id uuid:=gen_random_uuid(); negative_claim jsonb; negative_ack jsonb; negative_request jsonb; pos_done_command uuid:=gen_random_uuid(); pos_close_seal uuid:=gen_random_uuid(); pos_done_event uuid:=gen_random_uuid(); pos_done_env jsonb; pos_done_plan jsonb; local_order uuid:=gen_random_uuid(); local_line uuid:=gen_random_uuid(); local_pay1 uuid:=gen_random_uuid(); local_pay2 uuid:=gen_random_uuid(); local_draft uuid:=gen_random_uuid(); local_command uuid:=gen_random_uuid(); local_event uuid:=gen_random_uuid(); local_done uuid:=gen_random_uuid(); local_done_event uuid:=gen_random_uuid(); local_env jsonb; local_plan jsonb; local_projection jsonb; local_input jsonb; local_json jsonb; local_req jsonb;
begin
 insert into public.businesses(id,name) values(b,'Receipt counter QA');
 insert into public.shops(id,name) values(s,'Receipt counter QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(owner,b,'QA Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,owner,s);
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Counter QA device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',stamp,w,0);
 insert into auth.users(id) values(phone_auth);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,phone_auth,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(phone,s,'Phone',phone_auth,true);
 epoch:=(private.tux_ops_protocol_claim_writer_v1(a,d,bd,gen_random_uuid())->>'epoch')::bigint;
 if has_function_privilege('authenticated','public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb)','execute') or has_function_privilege('anon','public.tux_ops_managed_primary_gateway_v1(uuid,uuid,text,jsonb)','execute') or not has_function_privilege('service_role','public.tux_ops_managed_secondary_gateway_v1(uuid,uuid,text,jsonb)','execute') then raise exception 'Managed gateway ACL incorrect';end if;
 begin perform public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'DISCOVER','{}');raise exception 'Default disabled capability exposed';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_GATEWAY_DISABLED' then raise;end if;end;
 if private.tux_ops_managed_discover_v1(phone_auth,phone)->>'writerRole'<>'SECONDARY' or private.tux_ops_managed_discover_v1(a,d)->>'writerRole'<>'PRIMARY' then raise exception 'Managed day discovery scope incorrect';end if;
 perform private.tux_ops_presence_login_v1(phone_auth,phone,bd,w,encode(sha256(convert_to('fake','UTF8')),'hex'),presence,repeat('b',64));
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
   'productModifierLinks','[]'::jsonb,'comboBeverageOptions','[]'::jsonb,'recipeLines','[]'::jsonb,'paymentMethods',jsonb_build_array(jsonb_build_object('id',method,'logicType','CASH','displayName','Cash','active',true),jsonb_build_object('id',digital,'logicType','DIGITAL','displayName','InstaPay','active',true)))));

 intent:=jsonb_build_object('requestedTotalMinor',94000,'paymentPreference','MIXED','paymentAllocations',jsonb_build_array(jsonb_build_object('method','CASH','amountMinor',40001),jsonb_build_object('method','INSTAPAY','amountMinor',53999)));
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations) values(req,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','MIXED','QA Customer','01012345678','[{}]',94000,94000,intent->'paymentAllocations');
 tracking:=public.claim_tux_online_order_request_v3(a,d,req);o:=(tracking->>'processingOrderId')::uuid;
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Counter Burger','unitPriceMinor',94000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null);
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'displayOrderNo',1,'idempotencyKey',req::text,'source','ONLINE','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker','createdAt',stamp,'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000,'discountMinor',0,'deliveryFeeMinor',0,'totalMinor',94000,'payments','[]'::jsonb,'onlinePaymentIntent',intent,'onlineCustomer',jsonb_build_object('name','QA Customer','normalizedPhone','01012345678'),'onlineOrderNumber',tracking->>'onlineOrderNumber','displayOrderLabel',tracking->>'onlineOrderNumber','lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 row_data:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',bd,'display_order_no',1,'idempotency_key',req::text,'source','ONLINE','status','ACTIVE','operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY','items_subtotal_minor',94000,'discount_minor',0,'total_minor',94000,'created_at',stamp,'updated_at',stamp,'configuration_version',1,'operational_revision',0,'snapshot_json',order_json);
 ev:=gen_random_uuid();env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','pending-place','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,'payload',jsonb_build_object('configurationVersion',1,'order',order_json,'inventoryMovements','[]'::jsonb));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','pending-place','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Counter Burger','unit_price_minor',94000,'quantity',1,'line_position',0,'snapshot_json',item_json))));
 env:=env||jsonb_build_object('writerProtocolVersion',1,'writerEpoch',epoch,'writerSequence',1,'writerDeviceId',d);
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Pending placement failed';end if;
 perform private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,1,ev);
 if private.tux_ops_presence_read_collection_v1(phone_auth,phone,bd,presence,repeat('b',64),o)->>'eligible'<>'false' then raise exception 'Preparing order eligible for collection';end if;
 if exists(select 1 from public.payments where order_id=o) or exists(select 1 from public.finance_movements where shop_id=s and source_kind='PAYMENT') then raise exception 'Premature tender ledger';end if;
 if exists(select 1 from private.recognized_order_payments_v2 where order_id=o) or (public.finance_day_report_v1(owner,s,bd)->>'grossOrderTotalMinor')::numeric is distinct from 0 then raise exception 'Pending order counted toward revenue';end if;
 begin insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at) values(pay,s,o,1,method,'Cash','CASH',94000,94000,0,stamp);raise exception 'Premature payment accepted';exception when raise_exception then if sqlerrm<>'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_REQUIRED' then raise;end if;end;
 snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
 if snap#>'{snapshot,orders,0,onlinePaymentIntent}' is distinct from intent or snap#>'{snapshot,orders,0,payments}' is distinct from '[]'::jsonb then raise exception 'Pending canonical snapshot incorrect';end if;
 original:=order_json;
 order_json:=jsonb_set(jsonb_set(order_json,'{lifecycle,revision}','1'),'{lifecycle,readyForPickupAt}',to_jsonb(stamp+interval '1 minute'));
 ev:=gen_random_uuid();ready_env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'aggregateType','ORDER','aggregateId',o,'idempotencyKey','pending-ready','eventType','ORDER_READY_FOR_PICKUP','payloadVersion',1,'createdAt',stamp+interval '1 minute','payload',jsonb_build_object('eventType','ORDER_READY_FOR_PICKUP','order',order_json,'transition',jsonb_build_object('at',stamp+interval '1 minute','revision',1,'fromStatus','ACTIVE','toStatus','ACTIVE','workerId',w,'workerName','QA Worker','reason',null,'stockRestored',null,'foodPrepared',null),'inventoryMovements','[]'::jsonb,'deliveryFailedExpense',null));
 ready_plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','pending-ready','eventType','ORDER_READY_FOR_PICKUP','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPDATE','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',o,'shop_id',s,'status','ACTIVE','updated_at',stamp+interval '1 minute','operational_revision',1,'snapshot_json',order_json),'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','incomingRevision',1,'expectedRevision',0,'statusColumn','status','expectedStatus','ACTIVE')),jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns','["id"]'::jsonb,'guard',null,'row',jsonb_build_object('id',ev,'shop_id',s,'business_day_id',bd,'order_id',o,'event_type','READY_FOR_PICKUP','worker_id',w,'worker_name_snapshot','QA Worker','operational_revision',1,'from_status','ACTIVE','to_status','ACTIVE','idempotency_key','pending-ready','created_at',stamp+interval '1 minute'))));
 ready_env:=ready_env||jsonb_build_object('writerProtocolVersion',1,'writerEpoch',epoch,'writerSequence',2,'writerDeviceId',d);
 if public.ingest_tux_operations_materialization_v1(a,d,ready_env,repeat('b',64),ready_plan)<>'APPLIED' then raise exception 'Ready failed';end if;
 perform private.tux_ops_protocol_register_receipt_v1(a,d,bd,epoch,2,ev);
 insert into private.operations_multidevice_gateway_capabilities(shop_id,business_day_id,epoch) values(s,bd,epoch); -- rolled-back fixture ONLY
 if public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'DISCOVER','{}')->>'writerRole'<>'SECONDARY' or public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'DISCOVER','{}') ? 'activationId' then raise exception 'Scoped gateway discovery failed';end if;
 if not(public.tux_ops_managed_secondary_gateway_v1(a,d,'DISCOVER','{}') ? 'activationId') then raise exception 'Primary activation identity missing';end if;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'CLAIM_SETTLEMENT',jsonb_build_object('dayId',bd,'epoch',epoch+1));raise exception 'Wrong epoch gateway accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_GATEWAY_DISABLED' then raise;end if;end;
 begin perform public.tux_ops_managed_secondary_gateway_v1(a,phone,'DISCOVER','{}');raise exception 'Forged device accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED' then raise;end if;end;
 begin insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json)
 values(gen_random_uuid(),s,'forged-managed-v1','ORDER_READY_FOR_PICKUP',1,repeat('b',64),ready_env);raise exception 'Legacy receipt bypass accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_LEGACY_RECEIPT_FENCED' then raise;end if;end;
 if exists(select 1 from public.payments where order_id=o) then raise exception 'Ready posted money';end if;
 if private.tux_ops_presence_read_collection_v1(phone_auth,phone,bd,presence,repeat('b',64),o)->>'eligible'<>'true' then raise exception 'Ready unpaid order not eligible';end if;
 begin perform private.tux_ops_presence_enqueue_done_v1(phone_auth,phone,bd,presence,repeat('b',64),cmd,o,0,1);raise exception 'Stale collection revision admitted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_STALE_ORDER_REVISION' then raise;end if;end;
 begin perform private.tux_ops_presence_enqueue_done_v1(phone_auth,phone,bd,presence,repeat('b',64),cmd,o,1,2);raise exception 'Stale collection config admitted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_STALE_CONFIGURATION' then raise;end if;end;
 if (private.tux_ops_managed_pickups_v1(phone_auth,phone,bd,presence,repeat('b',64))->>'activeOrderCount')::int<>1 then raise exception 'Scoped active board missing order';end if;
 begin perform private.tux_ops_managed_pickups_v1(a,d,bd,presence,repeat('b',64));raise exception 'Foreign presence projected board';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;
 insert into private.operations_multidevice_secondary_drafts(shop_id,business_day_id,epoch,device_id,worker_id,presence_id,draft_id,state)
 values(s,bd,epoch,phone,w,presence,v_draft_id,'OPEN');
 if private.tux_ops_close_prepare_v1(phone_auth,phone,bd,presence,repeat('b',64),seal)->>'state'<>'CLOSE_PREPARING' then raise exception 'Phone cannot request close preparation';end if;
 if private.tux_ops_close_prepare_v1(phone_auth,phone,bd,presence,repeat('b',64),seal)->>'state'<>'CLOSE_PREPARING' then raise exception 'Close prepare replay failed';end if;
 begin perform private.tux_ops_close_final_freeze_v1(a,d,bd,epoch,seal);raise exception 'Active order final freeze accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_NOT_READY' then raise;end if;end;
 begin perform private.tux_ops_protocol_enqueue_v1(phone_auth,phone,bd,presence,gen_random_uuid(),'PLACE_ORDER','{}',null,1);raise exception 'New sale admitted during close preparation';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_ADMISSION_FENCED' then raise;end if;end;
 ack:=private.tux_ops_presence_enqueue_done_v1(phone_auth,phone,bd,presence,repeat('b',64),cmd,o,1,1);
 if ack->>'state'<>'QUEUED' or private.tux_ops_claim_settlement_v1(a,d,bd,epoch)->>'commandId' is distinct from cmd::text then raise exception 'Collection not queued/claimed';end if;
 done_at:=stamp+interval '2 minutes';
 order_json:=jsonb_set(jsonb_set(jsonb_set(order_json,'{status}','"DONE"'),'{lifecycle,revision}','2'),'{lifecycle,doneAt}',to_jsonb(done_at))||jsonb_build_object('onlinePaymentSettlement',jsonb_build_object('settledAt',done_at,'workerId',w),'payments',jsonb_build_array(jsonb_build_object('id',pay,'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),'allocatedMinor',40001,'receivedMinor',40001,'changeMinor',0),jsonb_build_object('id',pay2,'method',jsonb_build_object('id',digital,'label','InstaPay','logicType','DIGITAL'),'allocatedMinor',53999,'receivedMinor',null,'changeMinor',null)));
 ev:=gen_random_uuid();env:=ready_env||jsonb_build_object('eventId',ev,'eventType','ORDER_MARKED_DONE','idempotencyKey','pending-done','createdAt',done_at);
 env:=env||jsonb_build_object('writerSequence',3,'secondaryCommandId',cmd);
 env:=jsonb_set(jsonb_set(jsonb_set(env,'{payload,eventType}','"ORDER_MARKED_DONE"'),'{payload,order}',order_json),'{payload,transition}',(ready_env#>'{payload,transition}')||jsonb_build_object('revision',2,'toStatus','DONE','at',done_at));
 plan:=ready_plan||jsonb_build_object('eventId',ev,'eventType','ORDER_MARKED_DONE','idempotencyKey','pending-done');
 plan:=jsonb_set(jsonb_set(jsonb_set(plan,'{mutations,0,row}',(ready_plan#>'{mutations,0,row}')||jsonb_build_object('status','DONE','operational_revision',2,'done_at',done_at,'updated_at',done_at,'snapshot_json',order_json)),'{mutations,0,guard}',(ready_plan#>'{mutations,0,guard}')||jsonb_build_object('incomingRevision',2,'expectedRevision',1)),'{mutations,1,row}',(ready_plan#>'{mutations,1,row}')||jsonb_build_object('id',ev,'event_type','MARKED_DONE','operational_revision',2,'to_status','DONE','idempotency_key','pending-done','created_at',done_at));
 plan:=jsonb_set(plan,'{mutations}',(plan->'mutations')||jsonb_build_array(jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','allocated_minor',40001,'received_minor',40001,'change_minor',0,'created_at',done_at)),jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',pay2,'shop_id',s,'order_id',o,'part_index',2,'payment_method_id',digital,'payment_method_label_snapshot','InstaPay','logic_type_snapshot','DIGITAL','allocated_minor',53999,'received_minor',null,'change_minor',null,'created_at',done_at))));
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',bd,'epoch',epoch,'envelope',env,'payloadDigest',repeat('c',64),'plan',jsonb_set(plan,'{mutations}',(plan->'mutations')-3)));raise exception 'Partial collection accepted';exception when raise_exception then if sqlerrm<>'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID' then raise;end if;end;
 if (select status from public.orders where id=o)<>'ACTIVE' or exists(select 1 from public.payments where order_id=o) or exists(select 1 from public.finance_movements where shop_id=s and source_kind='PAYMENT') then raise exception 'Partial collection leaked';end if;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',bd,'epoch',epoch,'envelope',jsonb_set(env,'{payload,order,payments,0,allocatedMinor}','40000'),'payloadDigest',repeat('d',64),'plan',plan));raise exception 'Changed canonical tender accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_TENDER_MISMATCH' then raise;end if;end;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',bd,'epoch',epoch,'envelope',env,'payloadDigest',repeat('c',64),'plan',plan)) is distinct from '"ACKNOWLEDGED"'::jsonb or public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',bd,'epoch',epoch,'envelope',env,'payloadDigest',repeat('c',64),'plan',plan)) is distinct from '"ACKNOWLEDGED"'::jsonb then raise exception 'Collection apply/replay failed';end if;
 if private.tux_ops_presence_enqueue_done_v1(phone_auth,phone,bd,presence,repeat('b',64),cmd,o,1,1)->>'state'<>'ACKNOWLEDGED' then raise exception 'Lost collection submit replay not exact';end if;
 if private.tux_ops_presence_read_collection_v1(phone_auth,phone,bd,presence,repeat('b',64),o)->>'eligible'<>'false' then raise exception 'Collected order remains eligible';end if;
 if (select count(*) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=bd)<>3 or (select count(*) from public.payments where order_id=o)<>2 or (select count(*) from public.order_status_events where order_id=o and event_type='MARKED_DONE')<>1 then raise exception 'Duplicate tender or canonical receipt';end if;
 if (select sum(allocated_minor) from public.payments where order_id=o)<>94000 or (select sum(amount_minor) from public.finance_movements where shop_id=s and finance_account_id=cash_account and source_kind='PAYMENT')<>40001 or (select sum(amount_minor) from public.finance_movements where shop_id=s and finance_account_id=digital_account and source_kind='PAYMENT')<>53999 then raise exception 'Actual tender ledger mismatch';end if;
 snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,bd);
 if snap#>'{snapshot,orders,0,onlinePaymentIntent}' is distinct from intent or snap#>>'{snapshot,orders,0,status}' is distinct from 'DONE' then raise exception 'Final snapshot incorrect';end if;
 if private.read_tux_online_order_public_status_v1(req)->>'status'<>'COLLECTED' then raise exception 'Tracking not collected';end if;
 if (select sum(allocated_minor) from private.recognized_order_payments_v2 where order_id=o)<>94000 or (select min(recognized_at) from private.recognized_order_payments_v2 where order_id=o) is distinct from done_at then raise exception 'Recognition date/amount incorrect';end if;
 if jsonb_array_length(private.tux_ops_managed_pickups_v1(phone_auth,phone,bd,presence,repeat('b',64))->'orders')<>0 then raise exception 'Completed order remained in active board';end if;
 -- Existing Ready order settlement is permitted during CLOSE_PREPARING.
 if private.tux_ops_close_status_v1(phone_auth,phone,bd,presence,repeat('b',64),seal)->>'state'<>'CLOSE_PREPARING' then raise exception 'Preparation state lost';end if;
 begin perform private.tux_ops_close_final_freeze_v1(a,d,bd,epoch,seal);raise exception 'Open secondary draft final freeze accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_NOT_READY' then raise;end if;end;
 update private.operations_multidevice_secondary_drafts set state='RESOLVED',resolved_at=clock_timestamp() where shop_id=s and draft_id=v_draft_id; -- fixture only
 begin perform private.tux_ops_close_final_freeze_v1(phone_auth,phone,bd,epoch,seal);raise exception 'Secondary final freeze accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_WRITER_STALE' then raise;end if;end;
 if private.tux_ops_close_final_freeze_v1(a,d,bd,epoch,seal)<>'FINAL_SEAL_REQUESTED' then raise exception 'Primary final freeze failed';end if;
 digest:=private.tux_ops_protocol_journal_digest_v1(s,bd,epoch,3);
 begin perform private.tux_ops_close_verify_journal_v1(a,d,bd,epoch,seal,fence,3,digest,false);raise exception 'Unresolved local draft proof accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_DRAFT_PROOF_REQUIRED' then raise;end if;end;
 begin perform private.tux_ops_close_verify_journal_v1(a,d,bd,epoch,seal,fence,2,digest,true);raise exception 'Incomplete local journal accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE' then raise;end if;end;
 if private.tux_ops_close_verify_journal_v1(a,d,bd,epoch,seal,fence,3,digest,true)<>'JOURNAL_VERIFIED' then raise exception 'Verified exact close journal failed';end if;
 if (select status from public.business_days where id=bd)<>'OPEN' or exists(select 1 from public.reconciliations where business_day_id=bd) then raise exception 'Journal proof auto-closed day';end if;
 select worker_session_id into original_session from private.operations_multidevice_presence where id=presence;
 update public.workers set pin_hash='new-fixture-pin' where id=w;
 begin perform private.tux_ops_close_preview_v1(phone_auth,phone,bd,presence,repeat('b',64),seal);raise exception 'Old worker credential retained close authority';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;
 if jsonb_array_length(private.tux_ops_presence_pin_candidates_v1(phone_auth,phone,bd))<>1 then raise exception 'Sealed day login cannot recover';end if;
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(unrelated_worker,s,'Other QA Worker','other-fixture-pin',true);
 begin perform private.tux_ops_presence_pin_login_v1(phone_auth,phone,bd,unrelated_worker,encode(sha256(convert_to('other-fixture-pin','UTF8')),'hex'),gen_random_uuid(),repeat('f',64));raise exception 'New wage after seal admitted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_ADMISSION_FENCED' then raise;end if;end;
 if exists(select 1 from public.worker_sessions where business_day_id=bd and worker_id=unrelated_worker) then raise exception 'Unrelated worker attendance created on sealed day';end if;
 begin perform private.tux_ops_presence_pin_login_v1(phone_auth,phone,bd,w,encode(sha256(convert_to('fake','UTF8')),'hex'),renewed,repeat('e',64));raise exception 'Old PIN digest accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CREDENTIAL_CHANGED' then raise;end if;end;
 if private.tux_ops_presence_pin_login_v1(phone_auth,phone,bd,w,encode(sha256(convert_to('new-fixture-pin','UTF8')),'hex'),renewed,repeat('e',64))->>'workerSessionId' is distinct from original_session::text then raise exception 'Sealed day relogin duplicated attendance';end if;
 if (select count(*) from public.worker_sessions where business_day_id=bd and worker_id=w)<>1 then raise exception 'Duplicate wage instance';end if;
 presence:=renewed;
 preview:=private.tux_ops_close_preview_v1(phone_auth,phone,bd,presence,repeat('e',64),seal);
 if (select sum((x->>'expectedMinor')::bigint) from jsonb_array_elements(preview->'methods') x)<>94000 then raise exception 'Wrong authoritative reconciliation amounts';end if;
 counts:=jsonb_build_array(jsonb_build_object('paymentMethodId',method,'actualMinor',40001),jsonb_build_object('paymentMethodId',digital,'actualMinor',53999));
 begin perform private.tux_ops_close_finalize_v1(phone_auth,phone,bd,presence,repeat('e',64),seal,close_id,repeat('a',64),counts);raise exception 'Stale close accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_PREVIEW_STALE' then raise;end if;end;
 begin perform private.tux_ops_close_finalize_v1(phone_auth,phone,bd,presence,repeat('e',64),seal,close_id,preview->>'fingerprint',counts-1);raise exception 'Missing count accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID' then raise;end if;end;
 closed:=public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'CLOSE_FINALIZE',jsonb_build_object('dayId',bd,'presenceId',presence,'proofDigest',repeat('e',64),'sealId',seal,'commandId',close_id,'fingerprint',preview->>'fingerprint','counts',counts));
 if closed->>'state'<>'CLOSED' or private.tux_ops_close_finalize_v1(phone_auth,phone,bd,presence,repeat('e',64),seal,close_id,preview->>'fingerprint',counts) is distinct from closed then raise exception 'Exact close replay failed';end if;
 if (select status from public.business_days where id=bd)<>'CLOSED' or (select count(*) from public.reconciliations where business_day_id=bd)<>1 or (select count(*) from public.reconciliation_lines where shop_id=s)<>2 or exists(select 1 from public.worker_sessions where business_day_id=bd and ended_at is null) then raise exception 'Close not atomic';end if;
 begin perform private.tux_ops_close_finalize_v1(phone_auth,phone,bd,presence,repeat('e',64),seal,close_id,preview->>'fingerprint',jsonb_set(counts,'{0,actualMinor}','0'));raise exception 'Changed close replay accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_REPLAY_CONFLICT' then raise;end if;end;
 update private.operations_multidevice_gateway_capabilities set revoked_at=clock_timestamp() where shop_id=s and business_day_id=bd;
 begin insert into public.operations_sync_event_receipts(event_id,shop_id,idempotency_key,event_type,payload_version,payload_sha256,envelope_json)
 values(gen_random_uuid(),s,'forged-after-revoke','ORDER_READY_FOR_PICKUP',1,repeat('b',64),ready_env);raise exception 'Revocation reopened legacy receipt bypass';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_LEGACY_RECEIPT_FENCED' then raise;end if;end;
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(next_day,s,'OPEN',clock_timestamp(),w,0);
 next_epoch:=(private.tux_ops_protocol_claim_writer_v1(a,d,next_day,gen_random_uuid())->>'epoch')::bigint;
 if next_epoch<=epoch then raise exception 'New day did not receive new epoch';end if;
 if not exists(select 1 from private.operations_multidevice_writer_epochs where business_day_id=bd and retired_at is not null) then raise exception 'Old exact epoch not retained';end if;
 begin perform public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'DISCOVER','{}');raise exception 'New day inherited prior capability';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_GATEWAY_DISABLED' then raise;end if;end;
 -- New day has no gateway capability. Private isolated fixture only: POS typed
 -- draft/admission/claimed materialization must match immutable server projection.
 insert into private.operations_multidevice_gateway_capabilities(shop_id,business_day_id,epoch) values(s,next_day,next_epoch); -- rolled-back fixture ONLY
 perform private.tux_ops_presence_login_v1(phone_auth,phone,next_day,w,encode(sha256(convert_to('new-fixture-pin','UTF8')),'hex'),pos_presence,repeat('f',64));
 if public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'REGISTER_POS_DRAFT',jsonb_build_object('dayId',next_day,'presenceId',pos_presence,'proofDigest',repeat('f',64),'draftId',abandoned)) is distinct from '"OPEN"'::jsonb or public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'RESOLVE_POS_DRAFT',jsonb_build_object('dayId',next_day,'presenceId',pos_presence,'proofDigest',repeat('f',64),'draftId',abandoned)) is distinct from '"RESOLVED"'::jsonb then raise exception 'Abandoned draft not safely resolved';end if;
 if private.tux_ops_register_pos_draft_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64),pos_draft)<>'OPEN' then raise exception 'POS draft registration failed';end if;
 stamp:=clock_timestamp();o:=gen_random_uuid();line:=gen_random_uuid();pay:=gen_random_uuid();pay2:=gen_random_uuid();ev:=gen_random_uuid();
 item_json:=jsonb_build_object('id',line,'productId',product,'productName','Counter Burger','unitPriceMinor',94000,'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb,'itemNote',null);
 order_json:=jsonb_build_object('id',o,'shopId',s,'businessDayId',next_day,'displayOrderNo',1,'posOrderNumber',1,'displayOrderLabel','POS-1','idempotencyKey',pos_draft::text,'source','POS','status','ACTIVE','operatorWorkerId',w,'operatorName','QA Worker','createdAt',stamp,
 'fulfillment',jsonb_build_object('orderTypeId',ot,'orderTypeLabel','Take Away','behavior','TAKE_AWAY','delivery',null),'items',jsonb_build_array(item_json),'orderNote',null,'itemsSubtotalMinor',94000,'discountMinor',0,'deliveryFeeMinor',0,'totalMinor',94000,
 'checkoutSnapshot',jsonb_build_object('configurationVersion',1),'payments',jsonb_build_array(jsonb_build_object('id',pay,'method',jsonb_build_object('id',method,'label','Cash','logicType','CASH'),'allocatedMinor',40001,'receivedMinor',50000,'changeMinor',9999),jsonb_build_object('id',pay2,'method',jsonb_build_object('id',digital,'label','InstaPay','logicType','DIGITAL'),'allocatedMinor',53999,'receivedMinor',null,'changeMinor',null)),
 'lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 pos_projection:=order_json-array['id','shopId','businessDayId','displayOrderNo','posOrderNumber','displayOrderLabel','operatorWorkerId','operatorName','createdAt','lifecycle'];
 pos_projection:=jsonb_set(jsonb_set(pos_projection,'{items,0}',item_json-'id'),'{payments}',(select jsonb_agg(x-'id' order by ord) from jsonb_array_elements(order_json->'payments') with ordinality q(x,ord)));
 pos_input:=jsonb_build_object('shopId',s,'businessDayId',next_day,'checkoutIntentKey',pos_draft);
 -- Exact negative POS receipt: durable reason, no stock/tender/index mutation, new draft allowed.
 perform private.tux_ops_register_pos_draft_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64),negative_draft);
 perform public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'SUBMIT_POS',jsonb_build_object('dayId',next_day,'presenceId',pos_presence,'proofDigest',repeat('f',64),'commandId',negative_command,'configurationVersion',1,'draft',jsonb_set(pos_input,'{checkoutIntentKey}',to_jsonb(negative_draft)),'projection',jsonb_set(pos_projection,'{idempotencyKey}',to_jsonb(negative_draft::text))));
 negative_claim:=public.tux_ops_managed_primary_gateway_v1(a,d,'CLAIM_MANAGED',jsonb_build_object('dayId',next_day,'epoch',next_epoch));
 if negative_claim->>'commandId' is distinct from negative_command::text then raise exception 'Negative test claim absent';end if;
 negative_request:=jsonb_build_object('dayId',next_day,'epoch',next_epoch,'commandId',negative_command,'rejectionId',negative_id,'serverInputDigest',negative_claim->>'inputDigest','reason','STOCK_UNAVAILABLE');
 negative_ack:=public.tux_ops_managed_primary_gateway_v1(a,d,'REJECT_POS',negative_request);
 if negative_ack->>'state'<>'REJECTED' or negative_ack->>'rejectionId' is distinct from negative_id::text or public.tux_ops_managed_primary_gateway_v1(a,d,'REJECT_POS',negative_request) is distinct from negative_ack then raise exception 'Negative acknowledgment replay mismatch';end if;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'REJECT_POS',jsonb_set(negative_request,'{rejectionId}',to_jsonb(gen_random_uuid())));raise exception 'Forged negative ID accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_NEGATIVE_CONFLICT' then raise;end if;end;
 if exists(select 1 from public.orders where business_day_id=next_day) or (select last_allocated_display_order_no from public.business_days where id=next_day)<>0 then raise exception 'Rejected POS advanced economics';end if;
 if private.tux_ops_resolve_pos_draft_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64),negative_draft)<>'RESOLVED' then raise exception 'Rejected draft unrecoverable';end if;
 if public.tux_ops_managed_secondary_gateway_v1(phone_auth,phone,'SUBMIT_POS',jsonb_build_object('dayId',next_day,'presenceId',pos_presence,'proofDigest',repeat('f',64),'commandId',pos_command,'configurationVersion',1,'draft',pos_input,'projection',pos_projection))->>'state'<>'QUEUED' then raise exception 'Typed POS enqueue failed';end if;
 begin perform private.tux_ops_resolve_pos_draft_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64),pos_draft);raise exception 'Pending checkout draft discarded';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_COMMANDS_PENDING' then raise;end if;end;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'CLAIM_MANAGED',jsonb_build_object('dayId',next_day,'epoch',next_epoch))->>'commandId' is distinct from pos_command::text then raise exception 'Typed POS fixture claim failed';end if;
 row_data:=jsonb_build_object('id',o,'shop_id',s,'business_day_id',next_day,'display_order_no',1,'idempotency_key',pos_draft::text,'source','POS','status','ACTIVE','operator_worker_id',w,'operator_name_snapshot','QA Worker','order_type_id',ot,'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY','items_subtotal_minor',94000,'discount_minor',0,'total_minor',94000,'created_at',stamp,'updated_at',stamp,'configuration_version',1,'operational_revision',0,'snapshot_json',order_json);
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',next_day,'idempotencyKey','managed-pos-place','eventType','ORDER_PLACED','payloadVersion',1,'aggregateType','ORDER','aggregateId',o,'createdAt',stamp,'payload',jsonb_build_object('eventType','ORDER_PLACED','configurationVersion',1,'order',order_json,'inventoryMovements','[]'::jsonb),'writerProtocolVersion',1,'writerEpoch',next_epoch,'writerSequence',1,'writerDeviceId',d,'secondaryCommandId',pos_command);
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','ORDER_PLACED','idempotencyKey','managed-pos-place','mutations',jsonb_build_array(
 jsonb_build_object('table','orders','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',row_data,'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','operational_revision','incomingRevision',0)),
 jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',line,'shop_id',s,'order_id',o,'product_id',product,'product_name_snapshot','Counter Burger','unit_price_minor',94000,'quantity',1,'line_position',0,'snapshot_json',item_json)),
 jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',pay,'shop_id',s,'order_id',o,'part_index',1,'payment_method_id',method,'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','allocated_minor',40001,'received_minor',50000,'change_minor',9999,'created_at',stamp)),
 jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',pay2,'shop_id',s,'order_id',o,'part_index',2,'payment_method_id',digital,'payment_method_label_snapshot','InstaPay','logic_type_snapshot','DIGITAL','allocated_minor',53999,'received_minor',null,'change_minor',null,'created_at',stamp))));
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_POS',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',jsonb_set(env,'{payload,order,payments,0,allocatedMinor}','40000'),'payloadDigest',repeat('d',64),'plan',plan));raise exception 'Forged POS tender accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_POS_PROJECTION_MISMATCH' then raise;end if;end;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_POS',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',jsonb_set(env,'{payload,order,posOrderNumber}','2'),'payloadDigest',repeat('d',64),'plan',plan));raise exception 'Forged POS sequence accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_POS_SEQUENCE_MISMATCH' then raise;end if;end;
 if exists(select 1 from public.orders where id=o) then raise exception 'Rejected POS leaked';end if;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_POS',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',env,'payloadDigest',repeat('d',64),'plan',plan)) is distinct from '"ACKNOWLEDGED"'::jsonb or public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_POS',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',env,'payloadDigest',repeat('d',64),'plan',plan)) is distinct from '"ACKNOWLEDGED"'::jsonb then raise exception 'Typed POS materialization/replay failed';end if;
 if (select count(*) from public.orders where id=o)<>1 or (select count(*) from public.payments where order_id=o)<>2 or (select last_allocated_display_order_no from public.business_days where id=next_day)<>1 or (select state from private.operations_multidevice_secondary_drafts where shop_id=s and business_day_id=next_day and draft_id=pos_draft)<>'RESOLVED' then raise exception 'POS journal or draft resolution not atomic';end if;
 -- Already-paid POS completion, unlike online first settlement. Close is blocked by active order.
 if private.tux_ops_managed_pickups_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64))#>>'{orders,0,source}'<>'POS' or private.tux_ops_managed_pickups_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64))#>>'{orders,0,posOrderNumber}'<>'1' then raise exception 'POS not projected to secondary';end if;
 perform private.tux_ops_close_prepare_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64),pos_close_seal);
 begin perform private.tux_ops_close_final_freeze_v1(a,d,next_day,next_epoch,pos_close_seal);raise exception 'Active POS permitted final close';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_NOT_READY' then raise;end if;end;
 if private.tux_ops_presence_enqueue_done_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64),pos_done_command,o,0,1)->>'state'<>'QUEUED' then raise exception 'POS Done queue absent';end if;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'CLAIM_MANAGED',jsonb_build_object('dayId',next_day,'epoch',next_epoch))->>'commandId' is distinct from pos_done_command::text then raise exception 'POS Done claim absent';end if;
 done_at:=clock_timestamp();order_json:=jsonb_set(jsonb_set(jsonb_set(order_json,'{status}','"DONE"'),'{lifecycle,revision}','1'),'{lifecycle,doneAt}',to_jsonb(done_at));
 pos_done_env:=jsonb_build_object('eventId',pos_done_event,'shopId',s,'businessDayId',next_day,'aggregateType','ORDER','aggregateId',o,'idempotencyKey','managed-pos-done','eventType','ORDER_MARKED_DONE','payloadVersion',1,'createdAt',done_at,'writerProtocolVersion',1,'writerEpoch',next_epoch,'writerSequence',2,'writerDeviceId',d,'secondaryCommandId',pos_done_command,'payload',jsonb_build_object('eventType','ORDER_MARKED_DONE','order',order_json,'transition',jsonb_build_object('at',done_at,'revision',1,'fromStatus','ACTIVE','toStatus','DONE','workerId',w,'workerName','QA Worker','reason',null,'stockRestored',null,'foodPrepared',null),'inventoryMovements','[]'::jsonb,'deliveryFailedExpense',null));
 pos_done_plan:=jsonb_build_object('eventId',pos_done_event,'shopId',s,'idempotencyKey','managed-pos-done','eventType','ORDER_MARKED_DONE','mutations',jsonb_build_array(jsonb_build_object('table','orders','mode','UPDATE','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',o,'shop_id',s,'status','DONE','done_at',done_at,'updated_at',done_at,'operational_revision',1,'snapshot_json',order_json),'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','incomingRevision',1,'expectedRevision',0,'statusColumn','status','expectedStatus','ACTIVE')),jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns','["id"]'::jsonb,'guard',null,'row',jsonb_build_object('id',pos_done_event,'shop_id',s,'business_day_id',next_day,'order_id',o,'event_type','MARKED_DONE','worker_id',w,'worker_name_snapshot','QA Worker','operational_revision',1,'from_status','ACTIVE','to_status','DONE','idempotency_key','managed-pos-done','created_at',done_at))));
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',jsonb_set(pos_done_env,'{payload,order,payments,0,allocatedMinor}','40000'),'payloadDigest',repeat('e',64),'plan',pos_done_plan));raise exception 'POS Done changed tender';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_TENDER_MISMATCH' then raise;end if;end;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',pos_done_env,'payloadDigest',repeat('e',64),'plan',pos_done_plan)) is distinct from '"ACKNOWLEDGED"'::jsonb or public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_DONE',jsonb_build_object('dayId',next_day,'epoch',next_epoch,'envelope',pos_done_env,'payloadDigest',repeat('e',64),'plan',pos_done_plan)) is distinct from '"ACKNOWLEDGED"'::jsonb then raise exception 'POS Done failed';end if;
 if (select count(*) from public.payments where order_id=o)<>2 or (select sum(allocated_minor) from public.payments where order_id=o)<>94000 or (select count(*) from public.order_status_events where order_id=o and event_type='MARKED_DONE')<>1 or private.tux_ops_managed_pickups_v1(phone_auth,phone,next_day,pos_presence,repeat('f',64))->>'activeOrderCount'<>'0' then raise exception 'POS completion duplicated tender or remained active';end if;
 -- Previously admitted offline local sale uses its frozen v1 snapshot even after v2 publication.
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) select shop_id,2,jsonb_set(bundle_json,'{snapshot,products,0,priceMinor}','99999') from public.operations_configuration_snapshots where shop_id=s and version=1;
 if private.tux_ops_local_pos_config_v1(a,d,next_day,next_epoch,1) is distinct from (select bundle_json from public.operations_configuration_snapshots where shop_id=s and version=1) then raise exception 'Historical config lookup changed';end if;
 begin perform private.tux_ops_local_pos_config_v1(phone_auth,phone,next_day,next_epoch,1);raise exception 'Secondary read local authority';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_WRITER_STALE' then raise;end if;end;
 local_json:=(env#>'{payload,order}')||jsonb_build_object('id',local_order,'idempotencyKey',local_draft::text,'displayOrderNo',2,'posOrderNumber',2,'displayOrderLabel','POS-2');
 local_json:=jsonb_set(jsonb_set(jsonb_set(local_json,'{items,0,id}',to_jsonb(local_line)),'{payments,0,id}',to_jsonb(local_pay1)),'{payments,1,id}',to_jsonb(local_pay2));
 local_input:=jsonb_set(pos_input,'{checkoutIntentKey}',to_jsonb(local_draft));local_projection:=jsonb_set(pos_projection,'{idempotencyKey}',to_jsonb(local_draft::text));
 local_env:=(env-'secondaryCommandId')||jsonb_build_object('eventId',local_event,'aggregateId',local_order,'idempotencyKey','managed-local-pos','writerSequence',3);local_env:=jsonb_set(local_env,'{payload,order}',local_json);
 local_plan:=plan||jsonb_build_object('eventId',local_event,'idempotencyKey','managed-local-pos');
 local_plan:=jsonb_set(local_plan,'{mutations,0,row}',(plan#>'{mutations,0,row}')||jsonb_build_object('id',local_order,'display_order_no',2,'idempotency_key',local_draft::text,'snapshot_json',local_json));
 local_plan:=jsonb_set(local_plan,'{mutations,1,row}',(plan#>'{mutations,1,row}')||jsonb_build_object('id',local_line,'order_id',local_order,'snapshot_json',local_json#>'{items,0}'));
 local_plan:=jsonb_set(local_plan,'{mutations,2,row}',(plan#>'{mutations,2,row}')||jsonb_build_object('id',local_pay1,'order_id',local_order));
 local_plan:=jsonb_set(local_plan,'{mutations,3,row}',(plan#>'{mutations,3,row}')||jsonb_build_object('id',local_pay2,'order_id',local_order));
 local_req:=jsonb_build_object('dayId',next_day,'epoch',next_epoch,'commandId',local_command,'draft',local_input,'projection',local_projection,'envelope',local_env,'payloadDigest',repeat('f',64),'plan',local_plan);
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_POS',jsonb_set(local_req,'{envelope,writerSequence}','4'));raise exception 'Out-of-order local accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED' then raise;end if;end;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_POS',jsonb_set(local_req,'{envelope,payload,order,payments,0,allocatedMinor}','40000'));raise exception 'Forged local tender accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_POS_PROJECTION_MISMATCH' then raise;end if;end;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_POS',local_req) is distinct from '"ACKNOWLEDGED"'::jsonb or public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_POS',local_req) is distinct from '"ACKNOWLEDGED"'::jsonb then raise exception 'Local POS replay failed';end if;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_POS',jsonb_set(local_req,'{commandId}',to_jsonb(gen_random_uuid())));raise exception 'Duplicate local command accepted';exception when raise_exception then if sqlerrm not in ('TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED','TUX_MULTIDEVICE_LOCAL_POS_CONFLICT') then raise;end if;end;
 if (select count(*) from public.orders where id=local_order)<>1 or (select count(*) from public.payments where order_id=local_order)<>2 or (select last_allocated_display_order_no from public.business_days where id=next_day)<>2 then raise exception 'Local economics duplicated';end if;
 begin perform private.tux_ops_close_final_freeze_v1(a,d,next_day,next_epoch,pos_close_seal);raise exception 'Offline POS active bypassed close';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CLOSE_NOT_READY' then raise;end if;end;


 -- Local paid completion also replays after menu publication; no re-settlement.
 done_at:=clock_timestamp();local_json:=jsonb_set(jsonb_set(jsonb_set(local_json,'{status}','"DONE"'),'{lifecycle,revision}','1'),'{lifecycle,doneAt}',to_jsonb(done_at));
 local_env:=(pos_done_env-'secondaryCommandId')||jsonb_build_object('eventId',local_done_event,'aggregateId',local_order,'idempotencyKey','managed-local-done','createdAt',done_at,'writerSequence',4);
 local_env:=jsonb_set(jsonb_set(local_env,'{payload,order}',local_json),'{payload,transition,at}',to_jsonb(done_at));
 local_plan:=pos_done_plan||jsonb_build_object('eventId',local_done_event,'idempotencyKey','managed-local-done');
 local_plan:=jsonb_set(local_plan,'{mutations,0,row}',(pos_done_plan#>'{mutations,0,row}')||jsonb_build_object('id',local_order,'done_at',done_at,'updated_at',done_at,'snapshot_json',local_json));
 local_plan:=jsonb_set(local_plan,'{mutations,1,row}',(pos_done_plan#>'{mutations,1,row}')||jsonb_build_object('id',local_done_event,'order_id',local_order,'idempotency_key','managed-local-done','created_at',done_at));
 local_req:=jsonb_build_object('dayId',next_day,'epoch',next_epoch,'commandId',local_done,'orderId',local_order,'configurationVersion',1,'expectedOrderRevision',0,'envelope',local_env,'payloadDigest',repeat('1',64),'plan',local_plan);
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_DONE',jsonb_set(local_req,'{commandId}',to_jsonb(local_command)));raise exception 'Local cross-type command replay accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_LOCAL_DONE_CONFLICT' then raise;end if;end;
 begin perform public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_DONE',jsonb_set(local_req,'{envelope,payload,order,payments,0,allocatedMinor}','40000'));raise exception 'Local Done tender tampering accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_TENDER_MISMATCH' then raise;end if;end;
 if public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_DONE',local_req) is distinct from '"ACKNOWLEDGED"'::jsonb or public.tux_ops_managed_primary_gateway_v1(a,d,'MATERIALIZE_LOCAL_DONE',local_req) is distinct from '"ACKNOWLEDGED"'::jsonb then raise exception 'Local Done replay failed';end if;
 if (select count(*) from public.payments where order_id=local_order)<>2 or (select sum(allocated_minor) from public.payments where order_id=local_order)<>94000 or (select count(*) from public.order_status_events where order_id=local_order and event_type='MARKED_DONE')<>1 then raise exception 'Local Done duplicated tender';end if;
 if private.tux_ops_close_final_freeze_v1(a,d,next_day,next_epoch,pos_close_seal)<>'FINAL_SEAL_REQUESTED' then raise exception 'Local Done did not clear active close blocker';end if;
 digest:=private.tux_ops_protocol_journal_digest_v1(s,next_day,next_epoch,4);
 if private.tux_ops_close_verify_journal_v1(a,d,next_day,next_epoch,pos_close_seal,gen_random_uuid(),4,digest,true)<>'JOURNAL_VERIFIED' then raise exception 'Exact local and secondary journal proof failed';end if;

end $test$;
-- Fresh server opening requires an authenticated designated existing device.
do $opening$
declare s uuid:='11111111-1111-4111-8111-111111111111'; b uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); d2 uuid:=gen_random_uuid(); w uuid:='44444444-4444-4444-8444-444444444444'; binding uuid:=gen_random_uuid(); activation uuid:=gen_random_uuid(); hydration uuid:=gen_random_uuid(); method uuid:=gen_random_uuid(); cfg jsonb; prepared jsonb; replay jsonb; result jsonb; day_id uuid; epoch bigint; digest text; stock_item uuid:='77777777-7777-4777-8777-777777777777'; stock_move uuid:='88888888-8888-4888-8888-888888888888'; stock_move2 uuid:=gen_random_uuid(); stock_proof uuid:=gen_random_uuid(); stock_proof2 uuid:=gen_random_uuid(); stock_snapshot jsonb; initial_attendance jsonb; initial_session uuid; attendance_digest text; credential text:=encode(sha256(convert_to('fixture-open-pin','UTF8')),'hex');
begin
 insert into public.businesses(id,name) values(b,'Atomic opening QA');insert into public.shops(id,name) values(s,'Atomic opening QA');insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(a),(a2);insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true),(gen_random_uuid(),s,a2,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Counter primary',a,true),(d2,s,'TUX Operations Desktop',a2,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fixture-open-pin',true);
 begin perform private.tux_ops_prepare_primary_open_v1(a,d,w,credential,activation);raise exception 'Unbound primary opened';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRIMARY_BINDING_REQUIRED' then raise;end if;end;
 insert into private.operations_multidevice_primary_bindings(shop_id,device_id,auth_user_id,binding_id) values(s,d,a,binding);
 begin insert into private.operations_multidevice_primary_bindings(shop_id,device_id,auth_user_id,binding_id) values(s,d2,a2,gen_random_uuid());raise exception 'Duplicated primary binding';exception when unique_violation then null;end;
 begin perform private.tux_ops_prepare_primary_open_v1(a2,d2,w,credential,activation);raise exception 'Untrusted desktop label obtained binding';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRIMARY_BINDING_REQUIRED' then raise;end if;end;
 begin perform private.tux_ops_prepare_primary_open_v1(a2,d,w,credential,activation);raise exception 'Stolen device ID opened';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED' then raise;end if;end;
 begin perform private.tux_ops_prepare_primary_open_v1(a,d,w,credential,activation);raise exception 'Missing config opened';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_OPEN_CONFIGURATION_REQUIRED' then raise;end if;end;
 if exists(select 1 from public.business_days where shop_id=s) or exists(select 1 from private.operations_multidevice_writer_epochs where shop_id=s) then raise exception 'Opening failure leaked canonical day';end if;
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
 cfg:=jsonb_build_object('snapshot',jsonb_build_object('paymentMethods',jsonb_build_array(jsonb_build_object('id',method,'logicType','CASH','active',true,'requiresReconciliation',true))));
 insert into public.operations_configuration_snapshots(shop_id,version,bundle_json) values(s,1,cfg);
 -- Existing legacy day, including overdue, is never assigned a fresh epoch.
 day_id:=gen_random_uuid();insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(day_id,s,'OPEN',clock_timestamp()-interval '2 days',w,0);
 result:=private.tux_ops_prepare_primary_open_v1(a,d,w,credential,activation);if result->>'state'<>'RECOVERY_REQUIRED' or result->>'requiresPreviousDayClose'<>'true' or result->>'businessDayId' is distinct from day_id::text or exists(select 1 from private.operations_multidevice_writer_epochs where shop_id=s) then raise exception 'Old day adopted or silently closed';end if;
 -- Fixture-only reset: close prior row explicitly to test fresh preparation.
 update public.business_days set status='CLOSED',ended_at=clock_timestamp(),ended_by_worker_id=w where id=day_id;
 prepared:=private.tux_ops_prepare_primary_open_v1(a,d,w,credential,activation);replay:=private.tux_ops_prepare_primary_open_v1(a,d,w,credential,activation);
 if prepared->>'state'<>'SERVER_PREPARED' or prepared-'serverNow' is distinct from replay-'serverNow' then raise exception 'Atomic lost opening reply did not replay identity';end if;
 day_id:=(prepared->>'businessDayId')::uuid;epoch:=(prepared->>'writerEpoch')::bigint;
 if (select count(*) from public.business_days where shop_id=s and status='OPEN')<>1 or (select count(*) from private.operations_multidevice_writer_epochs where shop_id=s)<>1 or exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=s) or exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=day_id) then raise exception 'Preparation activated attendance/capability or opened duplicate';end if;
 if private.tux_ops_prepare_primary_open_v1(a,d,w,credential,gen_random_uuid())->>'state'<>'RECOVERY_REQUIRED' then raise exception 'Second open bypassed prepared day';end if;
 begin perform private.tux_ops_prepare_primary_open_v1(a,d,w,repeat('a',64),activation);raise exception 'Invalid credential replay';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_CREDENTIAL_CHANGED' then raise;end if;end;
 begin insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at) values(gen_random_uuid(),s,day_id,w,d,clock_timestamp());raise exception 'Prepared attendance bypass';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PREPARED_DAY_FENCED' then raise;end if;end;
 digest:=private.tux_ops_protocol_journal_digest_v1(s,day_id,epoch,0);
 begin perform private.tux_ops_ack_primary_hydration_v1(a,d,activation,hydration,repeat('a',64));raise exception 'Forged genesis accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_OPEN_HYDRATION_INVALID' then raise;end if;end;
 result:=private.tux_ops_ack_primary_hydration_v1(a,d,activation,hydration,digest);if result->>'state'<>'LOCAL_HYDRATION_RECORDED' or private.tux_ops_ack_primary_hydration_v1(a,d,activation,hydration,digest) is distinct from result then raise exception 'Hydration ACK not idempotent';end if;
 begin perform private.tux_ops_ack_primary_hydration_v1(a,d,activation,gen_random_uuid(),digest);raise exception 'Hydration identity changed';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_OPEN_HYDRATION_CONFLICT' then raise;end if;end;
 if exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=s) or has_function_privilege('authenticated','private.tux_ops_prepare_primary_open_v1(uuid,uuid,uuid,text,uuid)','execute') then raise exception 'Prepared day activated';end if;
 -- Canonical stock proof parity vector; late Admin movement changes the watermark.
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active) values(stock_item,s,'Beef','g','RECIPE_TRACKED',true);
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,worker_id,idempotency_key,created_at) values(stock_move,s,null,stock_item,'ADMIN_ADJUSTMENT',1000000,0,w,'stock-baseline-fixture','2026-12-27T13:00:00Z');
 if private.tux_ops_stock_baseline_snapshot_v1(s)->>'state'<>'SYNC_REQUIRED' then raise exception 'Unpublished stock cursor accepted';end if;
 update public.inventory_movement_feed set delivered_sequence=1 where shop_id=s and movement_id=stock_move;
 stock_snapshot:=private.tux_ops_stock_baseline_snapshot_v1(s);
 if stock_snapshot->>'digest' is distinct from '8a3e3e93d3d30beb01878c8f7568ad8a33f1368900981f9219c1b4134103892e' then raise exception 'Stock SQLite/PG digest parity mismatch: %',stock_snapshot;end if;
 result:=private.tux_ops_ack_stock_baseline_v1(a,d,activation,stock_proof,1,1,1,stock_snapshot->>'digest');if result->>'state'<>'BASELINE_RECORDED' or private.tux_ops_ack_stock_baseline_v1(a,d,activation,stock_proof,1,1,1,stock_snapshot->>'digest') is distinct from result then raise exception 'Baseline exact ACK/replay failed';end if;
 begin perform private.tux_ops_ack_stock_baseline_v1(a,d,activation,stock_proof,1,1,1,repeat('b',64));raise exception 'Changed exact stock proof accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_BASELINE_CONFLICT' then raise;end if;end;
 insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,worker_id,idempotency_key,created_at) values(stock_move2,s,null,stock_item,'ADMIN_ADJUSTMENT',-500000,0,w,'stock-baseline-change',clock_timestamp());
 if private.tux_ops_ack_stock_baseline_v1(a,d,activation,stock_proof,1,1,1,stock_snapshot->>'digest')->>'state'<>'SYNC_REQUIRED' then raise exception 'Stale offline stock proof activated';end if;
 update public.inventory_movement_feed set delivered_sequence=2 where shop_id=s and movement_id=stock_move2;
 stock_snapshot:=private.tux_ops_stock_baseline_snapshot_v1(s);
 if private.tux_ops_ack_stock_baseline_v1(a,d,activation,stock_proof2,2,2,1,stock_snapshot->>'digest')->>'state'<>'BASELINE_RECORDED' then raise exception 'Fresh stock baseline failed';end if;
 if (select count(*) from public.inventory_movements where shop_id=s)<>2 or (select sum(quantity_delta_micros) from public.inventory_movements where shop_id=s)<>500000 or exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=s) then raise exception 'Baseline mutated stock or enabled sales';end if;

 -- Initial one-per-worker attendance is not active Operations and may only
 -- follow exact current stock/configuration proof, never stale inventory.
 if private.tux_ops_prepare_initial_attendance_v1(a,d,activation,w,credential,stock_proof,1)->>'state'<>'SYNC_REQUIRED' then raise exception 'Stale stock created attendance';end if;
 if exists(select 1 from public.worker_sessions where business_day_id=day_id) then raise exception 'Stale stock accrued wages';end if;
 initial_attendance:=private.tux_ops_prepare_initial_attendance_v1(a,d,activation,w,credential,stock_proof2,1);
 if initial_attendance->>'state'<>'ATTENDANCE_PREPARED' or private.tux_ops_prepare_initial_attendance_v1(a,d,activation,w,credential,stock_proof2,1) is distinct from initial_attendance then raise exception 'Canonical initial attendance not idempotent';end if;
 initial_session:=(initial_attendance->>'workerSessionId')::uuid;
 if (select count(*) from public.worker_sessions where shop_id=s and business_day_id=day_id and worker_id=w)<>1 or (select worker_session_id from private.operations_multidevice_attendance where shop_id=s and business_day_id=day_id and worker_id=w) is distinct from initial_session then raise exception 'Duplicate or missing initial wage session';end if;
 begin perform public.tux_ops_managed_secondary_gateway_v1(a2,d2,'DISCOVER','{}');raise exception 'Initial attendance enabled secondary';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_GATEWAY_DISABLED' then raise;end if;end;
 result:=private.tux_ops_presence_login_v1(a2,d2,day_id,w,credential,gen_random_uuid(),repeat('c',64)); -- isolated private fixture only; public gate above remains closed
 if result->>'workerSessionId' is distinct from initial_session::text or (select count(*) from public.worker_sessions where business_day_id=day_id)<>1 then raise exception 'Same-worker second device duplicated attendance';end if;
 attendance_digest:=encode(sha256(convert_to('TUX_MANAGED_ATTENDANCE_V1:'||s::text||':'||day_id::text||':'||w::text||':'||initial_session::text||':'||to_char((initial_attendance->>'startedAt')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'UTF8')),'hex');
 begin perform private.tux_ops_ack_initial_attendance_v1(a,d,activation,initial_session,repeat('b',64));raise exception 'Forged attendance digest accepted';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_INITIAL_ATTENDANCE_INVALID' then raise;end if;end;
 result:=private.tux_ops_ack_initial_attendance_v1(a,d,activation,initial_session,attendance_digest);if result->>'state'<>'ATTENDANCE_RECORDED' or private.tux_ops_ack_initial_attendance_v1(a,d,activation,initial_session,attendance_digest) is distinct from result then raise exception 'Attendance ACK replay mismatch';end if;
 if exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=s) then raise exception 'Prepared attendance enabled sale gateway';end if;

 result:=private.tux_ops_primary_clock_v1(a,d,activation,day_id);
 if result->>'businessDayId' is distinct from day_id::text or result->>'activationId' is distinct from activation::text or result->>'writerEpoch' is distinct from epoch::text or result->>'requiresPreviousDayClose' is distinct from 'false' then raise exception 'Canonical clock scope mismatch: %',result;end if;
 begin perform private.tux_ops_primary_clock_v1(a2,d2,activation,day_id);raise exception 'Unbound phone obtained clock';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRIMARY_BINDING_REQUIRED' then raise;end if;end;
 begin perform private.tux_ops_primary_clock_v1(a,d,activation,gen_random_uuid());raise exception 'Unscoped clock obtained';exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_OPEN_CONFLICT' then raise;end if;end;
end $opening$;
select 'PASS staged secondary split settlement, immutable intent, stale configuration/revision, rollback, exact canonical ACK/replay';
rollback;
