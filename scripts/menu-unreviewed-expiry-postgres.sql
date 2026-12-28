-- Isolated expiry regression: unreviewed age without any subsequent online insert.
begin;
do $expiry_test$
declare
 s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
 w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid();
 stale_track uuid:=gen_random_uuid(); stale_claim uuid:=gen_random_uuid(); stale_list uuid:=gen_random_uuid();
 reserved uuid:=gen_random_uuid(); fresh uuid:=gen_random_uuid(); accepted uuid:=gen_random_uuid();
 other_shop uuid:=gen_random_uuid(); boundary uuid:=gen_random_uuid();
 o uuid; reserved_order uuid; accepted_key uuid:=gen_random_uuid(); tracking_key uuid:=gen_random_uuid();
 receipt jsonb; accepted_receipt jsonb; found_list jsonb; r uuid;
begin
 insert into public.shops(id,name) values(s,'Menu expiry QA'),(s2,'Other expiry QA');
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',now(),w,1);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 select x,s,case when x=stale_track then tracking_key when x=accepted then accepted_key else gen_random_uuid() end,
 repeat('a',64),repeat('b',64),'PICKUP','CASH','QA customer','[{}]',100
 from unnest(array[stale_track,stale_claim,stale_list,reserved,fresh,accepted,boundary]) x;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(other_shop,s2,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','Other guest','[{}]',100);
 reserved_order:=(public.claim_tux_online_order_request_v2(a,d,reserved)->>'processingOrderId')::uuid;
 o:=(public.claim_tux_online_order_request_v2(a,d,accepted)->>'processingOrderId')::uuid;
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
 operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
 items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
 values(o,s,bd,1,accepted::text,'ONLINE','ACTIVE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',100,0,100,now(),now(),0,
 jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'source','ONLINE','status','ACTIVE'));
 if (select status from public.online_order_requests where id=accepted)<>'ACCEPTED' then raise exception 'Fixture failed to accept';end if;
 -- Simulate delayed recovery of a previously claimed order retaining the durable reservation.
 update public.online_order_requests set status='PENDING',processing_device_id=null,processing_order_id=null,processing_started_at=null,processing_expires_at=null where id=reserved;
 update public.online_order_requests set created_at=now()-interval '7 hours' where id=any(array[stale_track,stale_claim,stale_list,reserved,accepted,other_shop]);
 update public.online_order_requests set created_at=now()-interval '6 hours' where id=boundary;
 -- No additional inserts after aging: expiry must be driven by read/claim boundaries.
 receipt:=public.read_tux_online_order_receipt_v1(stale_track,s,tracking_key,repeat('a',64));
 accepted_receipt:=public.read_tux_online_order_receipt_v1(accepted,s,accepted_key,repeat('a',64));
 if private.read_tux_online_order_public_status_v1(stale_track)->>'status' is distinct from 'REJECTED' then
   raise exception 'RED: stale unreviewed request is still SUBMITTED after seven hours';
 end if;
 if private.read_tux_online_order_public_status_v1(boundary)->>'status' is distinct from 'SUBMITTED' then raise exception 'Exact six-hour boundary changed';end if;
 if private.read_tux_online_order_public_status_v1(reserved)->>'status' is distinct from 'SUBMITTED' then raise exception 'Durable reservation expired';end if;
 if private.read_tux_online_order_public_status_v1(accepted)->>'status' is distinct from 'PREPARING' then raise exception 'Accepted order expired';end if;
 begin
  perform public.claim_tux_online_order_request_v2(a,d,stale_claim);
  raise exception 'RED: stale unreviewed request could be claimed';
 exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_ALREADY_RESOLVED' then raise;end if;end;
 if exists(select 1 from private.online_order_processing_reservations where request_id=stale_claim) then raise exception 'Stale claim created a durable reservation';end if;
 if public.read_tux_online_order_tracking_v1(receipt->>'trackingToken',repeat('c',64))->>'status' is distinct from 'REJECTED' then raise exception 'Guest tracking did not expire';end if;
 if (select status from public.online_order_requests where id=stale_track)<>'REJECTED' then raise exception 'Tracking did not persist canonical expiry';end if;
 found_list:=public.list_tux_online_order_requests_v2(a,d,100);
 foreach r in array array[stale_track,stale_claim,stale_list] loop
  if exists(select 1 from jsonb_array_elements(found_list) x where x->>'requestId'=r::text)
   or (select status from public.online_order_requests where id=r)<>'REJECTED'
   or (select rejection_reason from public.online_order_requests where id=r)<>'INTAKE_EXPIRED_UNREVIEWED'
   then raise exception 'List exposed or failed to persist expired request';end if;
 end loop;
 if not exists(select 1 from jsonb_array_elements(found_list) x where x->>'requestId'=reserved::text)
 or not exists(select 1 from jsonb_array_elements(found_list) x where x->>'requestId'=fresh::text)
 or not exists(select 1 from jsonb_array_elements(found_list) x where x->>'requestId'=boundary::text)
 then raise exception 'Fresh/boundary/reserved request wrongly removed';end if;
 if (public.claim_tux_online_order_request_v2(a,d,reserved)->>'processingOrderId')::uuid is distinct from reserved_order then raise exception 'Reserved retry changed order identity';end if;
 if public.read_tux_online_order_receipt_v1(accepted,s,accepted_key,repeat('a',64)) is distinct from accepted_receipt then raise exception 'Accepted idempotent receipt changed';end if;
 if (select status from public.online_order_requests where id=other_shop)<>'PENDING' then raise exception 'Wrong shop expiry mutation';end if;
 if has_function_privilege('anon','private.expire_tux_unreviewed_online_requests_v1(uuid,uuid)','execute')
 or has_function_privilege('authenticated','private.expire_tux_unreviewed_online_requests_v1(uuid,uuid)','execute')
 then raise exception 'Private expiry exposed';end if;
 raise notice 'PASS: no-insert 6h expiry, tracking/list consistency, direct stale claim denied, preserved reserved and accepted identity, strict boundary, tenant isolation';
end $expiry_test$;
rollback;
