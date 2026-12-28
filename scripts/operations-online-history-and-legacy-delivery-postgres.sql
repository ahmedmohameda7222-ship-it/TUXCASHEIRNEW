begin;
do $test$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); bd2 uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); delivery_type uuid:=gen_random_uuid(); zone uuid:=gen_random_uuid(); method uuid:=gen_random_uuid(); account uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); legacy uuid:=gen_random_uuid(); delivery_req uuid:=gen_random_uuid(); o uuid; p uuid:=gen_random_uuid(); k uuid:=gen_random_uuid(); claim jsonb; receipt jsonb; result jsonb; stamp timestamptz:=now()-interval '10 minutes'; alloc jsonb:='[{"method":"CASH","amountMinor":40001},{"method":"INSTAPAY","amountMinor":53999}]';
begin
 insert into public.businesses(id,name) values(b,'Legacy delivery QA');
 insert into public.shops(id,name) values(s,'Legacy delivery QA'),(other,'Other QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',stamp,w,5);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0),(delivery_type,s,'Delivery','DELIVERY',1);
 insert into public.delivery_zones(id,shop_id,name,fee_minor,active,sort_order) values(zone,s,'QA Zone',2000,true,0);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
 insert into public.finance_accounts(id,business_id,shop_id,account_type,name) values(account,b,s,'CASH','QA cash');
 insert into public.payment_method_finance_accounts(business_id,shop_id,payment_method_id,finance_account_id,active,created_at,updated_at) values(b,s,method,account,true,stamp-interval '1 minute',stamp-interval '1 minute');
 -- Exact submitted plan, no false contact/legacy split, scoped projection.
 begin insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations) values(req,s,k,repeat('a',64),repeat('b',64),'PICKUP','MIXED','QA Customer','[{}]',94000,94000,alloc);raise exception 'Missing phone accepted';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_PAYMENT_INTENT_INVALID' then raise;end if;end;
 begin insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations) values(req,s,k,repeat('a',64),repeat('b',64),'PICKUP','MIXED','QA Customer','01012345678','[{}]',94000,94001,alloc);raise exception 'Wrong split accepted';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_PAYMENT_INTENT_INVALID' then raise;end if;end;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations) values(req,s,k,repeat('a',64),repeat('b',64),'PICKUP','MIXED','QA Customer','01012345678','[{}]',94000,94000,alloc);
 receipt:=public.read_tux_online_order_receipt_v1(req,s,k,repeat('a',64));
 result:=public.list_tux_online_order_requests_v3(a,d,100);
 if result#>'{0,paymentAllocations}' is distinct from alloc or public.list_tux_online_order_requests_v2(a,d,100)#>'{0,paymentAllocations}' is not null then raise exception 'Modern/legacy projection wrong';end if;
 claim:=public.claim_tux_online_order_request_v3(a,d,req);o:=(claim->>'processingOrderId')::uuid;
 begin update public.online_order_requests set payment_allocations='[{"method":"CASH","amountMinor":94000}]' where id=req;raise exception 'Immutable split rewritten';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_PAYMENT_INTENT_IMMUTABLE' then raise;end if;end;
 begin perform public.reject_tux_online_order_request_v2(a,d,req,o,'<not plain>');raise exception 'Unsafe reason accepted';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_REJECTION_REASON_INVALID' then raise;end if;end;
 perform public.reject_tux_online_order_request_v2(a,d,req,o,'Kitchen unavailable');perform public.reject_tux_online_order_request_v2(a,d,req,o,'Kitchen unavailable');
 if public.read_tux_online_order_tracking_v1(receipt->>'trackingToken',repeat('c',64))->>'rejectionReason' is distinct from 'Kitchen unavailable' then raise exception 'Public reason missing';end if;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor) values(legacy,s,gen_random_uuid(),repeat('d',64),repeat('b',64),'PICKUP','MIXED','QA Legacy','[{}]',94000);
 claim:=public.claim_tux_online_order_request_v3(a,d,legacy);
 if claim ? 'paymentAllocations' then raise exception 'Invented legacy split';end if;
 perform public.reject_tux_online_order_request_v1(a,d,legacy,(claim->>'processingOrderId')::uuid,'Internal legacy');
 if private.read_tux_online_order_public_status_v1(legacy) ? 'rejectionReason' then raise exception 'Private legacy reason exposed';end if;
 result:=public.list_tux_rejected_online_order_requests_v1(a,d,100);
 if jsonb_array_length(result)<>2 or not exists(select 1 from jsonb_array_elements(result) x where x->>'requestId'=req::text and x->>'customerRejectionReason'='Kitchen unavailable' and x->>'resolvedAt' like '%Z') or exists(select 1 from jsonb_array_elements(result) x where x->>'requestId'=legacy::text and x->>'customerRejectionReason' is not null) then raise exception 'Rejected history incorrect';end if;
 if exists(select 1 from public.orders where shop_id=s) then raise exception 'Rejected requests became orders';end if;
 begin perform public.list_tux_rejected_online_order_requests_v1(gen_random_uuid(),d,100);raise exception 'Foreign rejection read';exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise;end if;end;
 -- A pre-existing POS receipt reserves 6. Legacy online delivery technical 7
 -- does not consume next POS-visible 7. Physical deferred finance behavior
 -- remains unchanged, and public delivery tracking maps true lifecycle states.
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json) values(gen_random_uuid(),s,bd,6,'old-pos','POS','DONE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,stamp,stamp,1,'{"displayOrderLabel":"OLD-6"}');
 begin insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,delivery_address,requested_shop_id,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,trusted_items,items_subtotal_minor) values(delivery_req,s,gen_random_uuid(),repeat('e',64),repeat('b',64),'DELIVERY','CASH','Legacy Delivery','01012345678','QA Address',s,zone,'QA Zone',2000,0,'[{}]',94000); raise exception 'Public delivery now accepted';exception when raise_exception then if sqlerrm<>'TUX_PUBLIC_DELIVERY_TEMPORARILY_DISABLED' then raise;end if;end;
 -- Disposable rollback fixture only: verify the new saved-address guard still
 -- denies fresh legacy requests even if the public-delivery gate is lifted.
 alter table public.online_order_requests disable trigger reject_new_public_delivery_v2;
 begin
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,delivery_address,requested_shop_id,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,trusted_items,items_subtotal_minor) values(delivery_req,s,gen_random_uuid(),repeat('e',64),repeat('b',64),'DELIVERY','CASH','Legacy Delivery','01012345678','QA Address',s,zone,'QA Zone',2000,0,'[{}]',94000);
 raise exception 'Fresh legacy delivery accepted';
 exception when raise_exception then if sqlerrm<>'TUX_DELIVERY_QUOTE_CHANGED' then raise;end if;end;
 -- Emulate a historical row predating both public and owned-address guards.
 -- Both are restored before any lifecycle, finance or tracking assertions.
 alter table public.online_order_requests disable trigger zz_guard_saved_delivery_quote_v1;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,delivery_address,requested_shop_id,delivery_zone_id,delivery_zone_name,delivery_fee_minor,delivery_minimum_order_minor,trusted_items,items_subtotal_minor) values(delivery_req,s,gen_random_uuid(),repeat('e',64),repeat('b',64),'DELIVERY','CASH','Legacy Delivery','01012345678','QA Address',s,zone,'QA Zone',2000,0,'[{}]',94000);
 alter table public.online_order_requests enable trigger zz_guard_saved_delivery_quote_v1;
 alter table public.online_order_requests enable trigger reject_new_public_delivery_v2;

 claim:=public.claim_tux_online_order_request_v3(a,d,delivery_req);o:=(claim->>'processingOrderId')::uuid;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,customer_name_snapshot,normalized_phone_snapshot,address_snapshot,delivery_zone_id,delivery_zone_label_snapshot,configured_delivery_fee_minor,final_delivery_fee_minor,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,configuration_version,operational_revision,snapshot_json) values(o,s,bd,7,delivery_req::text,'ONLINE','ACTIVE',w,'QA Worker',delivery_type,'Delivery','DELIVERY','Legacy Delivery','01012345678','QA Address',zone,'QA Zone',2000,2000,94000,0,96000,stamp,stamp,1,0,'{}');
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at) values(p,s,o,1,method,'Cash','CASH',96000,96000,0,stamp);
 if exists(select 1 from public.finance_movements where source_kind='PAYMENT' and source_id=p::text) or private.read_tux_online_order_public_status_v1(delivery_req)->>'status'<>'PREPARING' then raise exception 'Legacy delivery recognized before dispatch';end if;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json) values(gen_random_uuid(),s,bd,8,'new-pos','POS','DONE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,stamp,stamp,1,'{"posOrderNumber":7,"displayOrderLabel":"POS-7"}');
 begin insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json) values(gen_random_uuid(),s,bd,9,'duplicate-pos','POS','DONE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,stamp,stamp,1,'{"posOrderNumber":7,"displayOrderLabel":"POS-7"}');raise exception 'Duplicate POS visible accepted';exception when raise_exception then if sqlerrm<>'TUX_POS_RECEIPT_SEQUENCE_MISMATCH' then raise;end if;end;
 update public.orders set dispatched_at=stamp+interval '1 minute',operational_revision=1 where id=o;
 if private.read_tux_online_order_public_status_v1(delivery_req)->>'status'<>'OUT_FOR_DELIVERY' or exists(select 1 from private.recognized_order_payments_v2 where order_id=o) then raise exception 'Dispatch recognition/status wrong';end if;
 update public.orders set status='DONE',done_at=stamp+interval '2 minutes',operational_revision=2 where id=o;
 if private.read_tux_online_order_public_status_v1(delivery_req)->>'status'<>'DELIVERED' or (select sum(amount_minor) from public.finance_movements where shop_id=s and finance_account_id=account)<>96000 then raise exception 'Legacy actual delivery recognition wrong';end if;
 update public.orders set status='RETURNED',returned_at=stamp+interval '3 minutes',returned_by_worker_id=w,returned_by_worker_name_snapshot='QA Worker',return_reason='Legacy failed delivery',operational_revision=3 where id=o;
 insert into public.expenses(id,shop_id,business_day_id,kind,description,order_id,created_by_worker_id,created_at,updated_at) values(gen_random_uuid(),s,bd,'DELIVERY_FAILED','Legacy failed delivery',o,w,stamp+interval '3 minutes',stamp+interval '3 minutes');
 set constraints all immediate;
 if private.read_tux_online_order_public_status_v1(delivery_req)->>'status'<>'RETURNED' or (select sum(amount_minor) from public.finance_movements where shop_id=s and finance_account_id=account)<>0 then raise exception 'Legacy returned order did not compensate actual recognition';end if;
 update public.business_days set status='CLOSED',ended_at=stamp+interval '4 minutes',ended_by_worker_id=w where id=bd;
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd2,s,'OPEN',stamp+interval '4 minutes',w,99);
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json) values(gen_random_uuid(),s,bd2,100,'new-day-pos','POS','DONE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,stamp+interval '4 minutes',stamp+interval '4 minutes',1,'{"posOrderNumber":1,"displayOrderLabel":"POS-1"}');
 raise notice 'PASS exact submitted split, legacy rejected privacy, no fake order, scoped rejection, POS visible uniqueness and new day reset, legacy Delivery dispatch->Done->Returned correct tracking and finance';
end $test$;
rollback;
