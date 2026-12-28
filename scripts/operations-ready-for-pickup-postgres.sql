-- Native isolated PostgreSQL integration test. No production data.
begin;
do $pickup_test$
declare
 b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid(); ot uuid:=gen_random_uuid();
 method uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); pay uuid:=gen_random_uuid();
 ev uuid:=gen_random_uuid(); rejected uuid:=gen_random_uuid(); done_ev uuid:=gen_random_uuid();
 stamp timestamptz:=now()-interval '10 minutes'; ready_at timestamptz:=stamp+interval '2 minutes';
 old_snapshot jsonb; ready_snapshot jsonb; done_snapshot jsonb; transition_json jsonb; env jsonb; plan jsonb;
 bad_env jsonb; bad_plan jsonb; prior_finance jsonb; prior_payments jsonb; prior_inventory jsonb;
 owner_result jsonb;
begin
 insert into public.businesses(id,name) values(b,'Pickup QA');
 insert into public.shops(id,name) values(s,'Pickup QA'),(s2,'other Pickup QA');
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(owner_id,b,'QA Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,owner_id,s);
 insert into auth.users(id) values(a);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Device',a,true);
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(bd,s,'OPEN',stamp,w,1);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(req,s,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','QA Customer','[{}]',94000);
 o:=(public.claim_tux_online_order_request_v1(a,d,req)->>'processingOrderId')::uuid;
 old_snapshot:=jsonb_build_object('id',o,'shopId',s,'businessDayId',bd,'source','ONLINE','status','ACTIVE',
 'fulfillment',jsonb_build_object('behavior','TAKE_AWAY','orderTypeId',ot),'totalMinor',94000,
 'lifecycle',jsonb_build_object('revision',0,'doneAt',null,'cancellation',null,'returned',null));
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
 operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
 items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,snapshot_json)
 values(o,s,bd,1,'pickup-940','ONLINE','ACTIVE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',94000,0,94000,stamp,stamp,0,old_snapshot);
 if not exists(select 1 from public.online_order_requests where id=req and status='ACCEPTED' and accepted_order_id=o) then raise exception 'Canonical request not resolved from reserved order';end if;
 if not (select ready_for_pickup_required from public.online_order_requests where id=req) then raise exception 'New online pickup not fenced';end if;
 insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,allocated_minor,received_minor,change_minor,created_at)
 values(pay,s,o,1,method,'Cash','CASH',94000,100000,6000,stamp);
 select coalesce(jsonb_agg(to_jsonb(f) order by f.id),'[]') into prior_finance from public.finance_movements f where shop_id=s;
 select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]') into prior_payments from public.payments p where shop_id=s;
 select coalesce(jsonb_agg(to_jsonb(i) order by i.id),'[]') into prior_inventory from public.inventory_movements i where shop_id=s;
 ready_snapshot:=jsonb_set(jsonb_set(old_snapshot,'{lifecycle,revision}','1'),'{lifecycle,readyForPickupAt}',to_jsonb(ready_at));
 transition_json:=jsonb_build_object('at',ready_at,'revision',1,'fromStatus','ACTIVE','toStatus','ACTIVE','workerId',w,'workerName','QA Worker','reason',null,'stockRestored',null,'foodPrepared',null);
 env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'aggregateType','ORDER','aggregateId',o,'idempotencyKey','pickup-ready','eventType','ORDER_READY_FOR_PICKUP','payloadVersion',1,'createdAt',ready_at,
 'payload',jsonb_build_object('eventType','ORDER_READY_FOR_PICKUP','order',ready_snapshot,'transition',transition_json,'inventoryMovements','[]'::jsonb,'deliveryFailedExpense',null));
 plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey','pickup-ready','eventType','ORDER_READY_FOR_PICKUP','mutations',jsonb_build_array(
 jsonb_build_object('table','orders','mode','UPDATE','conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',o,'shop_id',s,'status','ACTIVE','updated_at',ready_at,'operational_revision',1,'snapshot_json',ready_snapshot),
 'guard',jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','incomingRevision',1,'expectedRevision',0,'statusColumn','status','expectedStatus','ACTIVE')),
 jsonb_build_object('table','order_status_events','mode','UPSERT','conflictColumns','["id"]'::jsonb,'guard',null,'row',jsonb_build_object('id',ev,'shop_id',s,'business_day_id',bd,'order_id',o,'event_type','READY_FOR_PICKUP','worker_id',w,'worker_name_snapshot','QA Worker','operational_revision',1,'from_status','ACTIVE','to_status','ACTIVE','idempotency_key','pickup-ready','created_at',ready_at))));
 -- Direct Done with no Ready marker must fail, even though a payment exists.
 bad_env:=jsonb_set(jsonb_set(jsonb_set(env||jsonb_build_object('eventId',rejected,'eventType','ORDER_MARKED_DONE','idempotencyKey','premature-done'),'{payload,eventType}','"ORDER_MARKED_DONE"'),'{payload,order}', jsonb_set(jsonb_set(old_snapshot,'{lifecycle,revision}','1'),'{status}','"DONE"')),'{payload,transition,toStatus}','"DONE"');
 bad_plan:=plan||jsonb_build_object('eventId',rejected,'eventType','ORDER_MARKED_DONE','idempotencyKey','premature-done');
 bad_plan:=jsonb_set(bad_plan,'{mutations,0,row,snapshot_json}',bad_env#>'{payload,order}');
 begin perform public.ingest_tux_operations_materialization_v1(a,d,bad_env,repeat('b',64),bad_plan);raise exception 'Premature Done accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PICKUP_READY_REQUIRED' then raise;end if;end;
 begin perform public.ingest_tux_operations_materialization_v1(gen_random_uuid(),d,env,repeat('a',64),plan);raise exception 'Unauthorized ready accepted';
 exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise;end if;end;
 begin perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),jsonb_set(plan,'{mutations,0,row,total_minor}','1'));raise exception 'Ready financial rewrite accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PICKUP_READY_INVALID' then raise;end if;end;
 begin perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),jsonb_set(plan,'{mutations}',(plan->'mutations')||jsonb_build_array(jsonb_build_object('table','payments'))));raise exception 'Ready extra financial mutation accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PICKUP_READY_INVALID' then raise;end if;end;
 begin perform public.ingest_tux_operations_materialization_v1(a,d,jsonb_set(env,'{payload,transition,revision}','2'),repeat('a',64),plan);raise exception 'Skipped revision accepted';
 exception when raise_exception then if sqlerrm not like 'TUX_DEPENDENCY_MISSING:order_revision.%' then raise;end if;end;
 if exists(select 1 from public.operations_sync_event_receipts where shop_id=s) then raise exception 'Rejected receipt persisted';end if;
 if to_regprocedure('private.read_tux_online_order_public_status_v1(uuid)') is not null then
   if private.read_tux_online_order_public_status_v1(req)->>'status'<>'PREPARING' then raise exception 'Pre-ready tracking invalid';end if;
 end if;
 -- Ordinary late Ready may not mutate a closed day. Exact accepted replay is tested below.
 begin
   update public.business_days set status='CLOSED',ended_at=ready_at,ended_by_worker_id=w where id=bd;
   begin perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan);raise exception 'Late ready accepted closed day';
   exception when raise_exception then if sqlerrm<>'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:day_already_closed' then raise;end if;end;
   raise exception 'ROLLBACK_CLOSED_DAY_FIXTURE';
 exception when raise_exception then if sqlerrm<>'ROLLBACK_CLOSED_DAY_FIXTURE' then raise;end if;end;
 if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Ready apply/replay failed';end if;
 if (select count(*) from public.order_status_events where order_id=o and event_type='READY_FOR_PICKUP')<>1
 or (select count(*) from public.operations_sync_event_receipts where event_id=ev)<>1
 or (select status from public.orders where id=o)<>'ACTIVE'
 or (select done_at from public.orders where id=o) is not null
 or (select operational_revision from public.orders where id=o)<>1
 or (select snapshot_json#>>'{lifecycle,readyForPickupAt}' from public.orders where id=o)::timestamptz is distinct from ready_at then raise exception 'Ready canonical state incorrect';end if;
 if prior_finance is distinct from (select coalesce(jsonb_agg(to_jsonb(f) order by f.id),'[]') from public.finance_movements f where shop_id=s)
 or prior_payments is distinct from (select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]') from public.payments p where shop_id=s)
 or prior_inventory is distinct from (select coalesce(jsonb_agg(to_jsonb(i) order by i.id),'[]') from public.inventory_movements i where shop_id=s) then raise exception 'Ready altered payment, finance or stock';end if;
 if not exists(select 1 from public.read_order_lifecycle_feed_v1(a,d,s,0,200) where order_id=o and event_type='READY_FOR_PICKUP' and status='ACTIVE' and operational_revision=1) then raise exception 'Ready missing from canonical lifecycle feed';end if;
 if to_regprocedure('private.read_tux_online_order_public_status_v1(uuid)') is not null then
   if private.read_tux_online_order_public_status_v1(req)->>'status'<>'READY_FOR_PICKUP' then raise exception 'Ready tracking invalid';end if;
 end if;
 begin perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan);raise exception 'Changed hash replay accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PROTOCOL_CONFLICT' then raise;end if;end;
 bad_env:=env||jsonb_build_object('eventId',rejected,'idempotencyKey','duplicate-ready');bad_plan:=plan||jsonb_build_object('eventId',rejected,'idempotencyKey','duplicate-ready');
 begin perform public.ingest_tux_operations_materialization_v1(a,d,bad_env,repeat('b',64),bad_plan);raise exception 'New receipt reused ready revision';
 exception when raise_exception then if sqlerrm<>'TUX_ORDER_STALE_OPERATIONAL_REVISION:ACTIVE:1' then raise;end if;end;
 -- A stale ready transition can be recorded as immutable review evidence.
 if public.record_tux_operations_offline_conflict_v1(a,d,bad_env,repeat('b',64),bad_plan,'LIFECYCLE_CONFLICT')->>'ok' is distinct from 'true'
 or public.report_tux_operations_offline_conflict_v1(a,d,rejected,jsonb_build_array(jsonb_build_object('envelope',bad_env,'plan',bad_plan,'payloadSha256',repeat('b',64))))->>'status' is distinct from 'UNRESOLVED' then raise exception 'Ready evidence allowlist missing';end if;
 owner_result:=public.resolve_admin_offline_conflict_v1(owner_id,s,rejected,gen_random_uuid(),'CONFIRM_CANONICAL','Pickup revision already accepted','[]',1);
 if owner_result->>'ok' is distinct from 'true' or (select canonical_resolution->>'readyForPickupAt' from private.operations_offline_conflicts where id=rejected)::timestamptz is distinct from ready_at then raise exception 'Owner canonical ready projection missing: %',owner_result;end if;
 done_snapshot:=jsonb_set(jsonb_set(jsonb_set(ready_snapshot,'{status}','"DONE"'),'{lifecycle,revision}','2'),'{lifecycle,doneAt}',to_jsonb(ready_at+interval '1 minute'));
 bad_env:=env||jsonb_build_object('eventId',done_ev,'idempotencyKey','pickup-done','eventType','ORDER_MARKED_DONE');
 bad_env:=jsonb_set(jsonb_set(jsonb_set(bad_env,'{payload,eventType}','"ORDER_MARKED_DONE"'),'{payload,order}',done_snapshot),'{payload,transition}',transition_json||jsonb_build_object('revision',2,'toStatus','DONE','at',ready_at+interval '1 minute'));
 bad_plan:=plan||jsonb_build_object('eventId',done_ev,'idempotencyKey','pickup-done','eventType','ORDER_MARKED_DONE');
 bad_plan:=jsonb_set(jsonb_set(jsonb_set(bad_plan,'{mutations,0,row}',(plan#>'{mutations,0,row}')||jsonb_build_object('status','DONE','operational_revision',2,'done_at',ready_at+interval '1 minute','updated_at',ready_at+interval '1 minute','snapshot_json',done_snapshot)), '{mutations,0,guard}',(plan#>'{mutations,0,guard}')||jsonb_build_object('incomingRevision',2,'expectedRevision',1)), '{mutations,1,row}',(plan#>'{mutations,1,row}')||jsonb_build_object('id',done_ev,'event_type','MARKED_DONE','operational_revision',2,'to_status','DONE','idempotency_key','pickup-done','created_at',ready_at+interval '1 minute'));
 begin perform public.ingest_tux_operations_materialization_v1(a,d,jsonb_set(bad_env,'{payload,order,lifecycle,readyForPickupAt}','null'),repeat('d',64),bad_plan);raise exception 'Ready timestamp was erased';
 exception when raise_exception then if sqlerrm<>'TUX_PICKUP_READY_INVALID' then raise;end if;end;
 if public.ingest_tux_operations_materialization_v1(a,d,bad_env,repeat('d',64),bad_plan)<>'APPLIED' then raise exception 'Done after Ready failed';end if;
 if (select status from public.orders where id=o)<>'DONE' or (select snapshot_json#>>'{lifecycle,readyForPickupAt}' from public.orders where id=o)::timestamptz is distinct from ready_at then raise exception 'Done drops ready milestone';end if;
 if to_regprocedure('private.read_tux_online_order_public_status_v1(uuid)') is not null then
   if private.read_tux_online_order_public_status_v1(req)->>'status'<>'COLLECTED' then raise exception 'Collected tracking invalid';end if;
 end if;
 raise notice 'PASS: ready receipt/replay/revision, tenant auth, closed day blocked, ledger unchanged, stale conflict evidence and Owner canonical resolution, feed and tracking, premature Done rejected, actual Done after Ready';
end $pickup_test$;
rollback;
