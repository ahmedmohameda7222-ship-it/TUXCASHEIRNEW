begin;
do $test$
declare s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); k uuid:=gen_random_uuid(); o uuid; result jsonb; receipt jsonb; snapshot jsonb;
begin
 insert into public.shops(id,name) values(s,'Reference QA');
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',now(),w,15);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(r,s,k,repeat('a',64),repeat('b',64),'PICKUP','CASH','QA Customer','[{}]',94000);
 receipt:=public.read_tux_online_order_receipt_v1(r,s,k,repeat('a',64));
 result:=public.list_tux_online_order_requests_v2(a,d,100);
 if result#>>'{0,onlineOrderNumber}' is distinct from receipt->>'orderNumber' or result::text like '%'||(receipt->>'trackingToken')||'%' then raise exception 'Wrong/missing reference or capability leaked in list';end if;
 begin perform public.list_tux_online_order_requests_v2(gen_random_uuid(),d,100);raise exception 'Unauthorized list';exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise;end if;end;
 result:=public.claim_tux_online_order_request_v2(a,d,r);
 if result->>'onlineOrderNumber' is distinct from receipt->>'orderNumber' or result::text like '%'||(receipt->>'trackingToken')||'%' then raise exception 'Wrong/missing reference or capability leaked in claim';end if;
 o:=(result->>'processingOrderId')::uuid;
 snapshot:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'source','ONLINE','status','ACTIVE','onlineOrderNumber','ON-9999');
 begin
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
  values(o,s,bd,15,r::text,'ONLINE','ACTIVE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,now(),now(),0,snapshot);
  raise exception 'Forged reference accepted';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_REFERENCE_INVALID' then raise;end if;end;
 snapshot:=snapshot||jsonb_build_object('onlineOrderNumber',receipt->>'orderNumber');
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
 values(o,s,bd,15,r::text,'ONLINE','ACTIVE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,now(),now(),0,snapshot);
 if not exists(select 1 from public.orders where id=o and display_order_no=15 and snapshot_json->>'onlineOrderNumber'=receipt->>'orderNumber') then raise exception 'Reference did not persist alongside separate POS number';end if;
 begin update public.orders set snapshot_json=snapshot_json-'onlineOrderNumber' where id=o;raise exception 'Reference erased';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_REFERENCE_IMMUTABLE' then raise;end if;end;
 if has_function_privilege('anon','public.list_tux_online_order_requests_v2(uuid,uuid,integer)','execute') or has_function_privilege('authenticated','public.claim_tux_online_order_request_v2(uuid,uuid,uuid)','execute') then raise exception 'Public privilege leak';end if;
 raise notice 'PASS: same ON receipt/list/claim, no tracking capability disclosure, device fence, forged reference denied, separate POS number, immutable snapshot';
end $test$;
rollback;
