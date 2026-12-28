-- Native secondary Ready materialization/receipt/ack atomicity fixture. No production data.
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
 owner_result jsonb; phone_auth uuid:=gen_random_uuid(); phone uuid:=gen_random_uuid(); presence uuid:=gen_random_uuid(); cmd uuid:=gen_random_uuid(); epoch bigint; reply jsonb;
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
 insert into auth.users(id) values(phone_auth);
 insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,phone_auth,'OPERATIONS_DEVICE',true);
 insert into public.devices(id,shop_id,label,auth_user_id,active) values(phone,s,'Phone',phone_auth,true);
 epoch:=(private.tux_ops_protocol_claim_writer_v1(a,d,bd,gen_random_uuid())->>'epoch')::bigint;
 if jsonb_array_length(private.tux_ops_presence_pin_candidates_v1(phone_auth,phone,bd))<>1 then raise exception 'Scoped candidates missing';end if;
 for i in 1..7 loop perform private.tux_ops_presence_pin_candidates_v1(phone_auth,phone,bd);end loop;
 begin perform private.tux_ops_presence_pin_candidates_v1(phone_auth,phone,bd);raise exception 'Rate-limited PIN candidates accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PIN_RATE_LIMIT' then raise;end if;end;
 perform private.tux_ops_presence_pin_login_v1(phone_auth,phone,bd,w,encode(sha256(convert_to('fake','UTF8')),'hex'),presence,repeat('b',64));
 if jsonb_array_length(private.tux_ops_presence_pin_candidates_v1(phone_auth,phone,bd))<>1 then raise exception 'Successful login did not clear rate limiter';end if;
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

 if private.tux_ops_presence_read_ready_v1(phone_auth,phone,bd,presence,repeat('b',64),o)->>'readyForPickup'<>'false' then raise exception 'Pre-Ready projection wrong';end if;
 begin perform private.tux_ops_presence_read_ready_v1(a,d,bd,presence,repeat('b',64),o);raise exception 'Foreign presence read accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_PRESENCE_INVALID' then raise;end if;end;
 env:=env||jsonb_build_object('writerProtocolVersion',1,'writerEpoch',epoch,'writerSequence',1,'writerDeviceId',d,'secondaryCommandId',cmd);
 perform private.tux_ops_presence_enqueue_ready_v1(phone_auth,phone,bd,presence,repeat('b',64),cmd,o,0);
 reply:=private.tux_ops_protocol_claim_next_v1(a,d,bd,epoch);
 if reply->>'commandId' is distinct from cmd::text then raise exception 'Wrong claimed command';end if;
 begin perform private.tux_ops_materialize_ready_v1(phone_auth,phone,bd,epoch,env,repeat('a',64),plan);raise exception 'Secondary writer accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_WRITER_STALE' then raise;end if;end;
 begin perform private.tux_ops_materialize_ready_v1(a,d,bd,epoch,jsonb_set(env,'{payload,transition,workerId}',to_jsonb(gen_random_uuid())),repeat('a',64),plan);raise exception 'Forged actor accepted';
 exception when raise_exception then if sqlerrm<>'TUX_MULTIDEVICE_COMMAND_RECEIPTS_MISMATCH' then raise;end if;end;
 begin perform private.tux_ops_materialize_ready_v1(a,d,bd,epoch,env,repeat('a',64),jsonb_set(plan,'{mutations,0,row,total_minor}','1'));raise exception 'Payment rewrite accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PICKUP_READY_INVALID' then raise;end if;end;
 if exists(select 1 from public.operations_sync_event_receipts where event_id=ev) or exists(select 1 from private.operations_multidevice_journal_receipts where event_id=ev) or (select operational_revision from public.orders where id=o)<>0 then raise exception 'Rejected transaction leaked writes';end if;
 if private.tux_ops_materialize_ready_v1(a,d,bd,epoch,env,repeat('a',64),plan)<>'ACKNOWLEDGED'
 or private.tux_ops_materialize_ready_v1(a,d,bd,epoch,env,repeat('a',64),plan)<>'ACKNOWLEDGED' then raise exception 'Exact Ready transaction replay failed';end if;
 if (select count(*) from public.operations_sync_event_receipts where event_id=ev)<>1 or
 (select count(*) from private.operations_multidevice_journal_receipts where event_id=ev)<>1 or
 (select count(*) from public.order_status_events where order_id=o and event_type='READY_FOR_PICKUP')<>1 or
 (select operational_revision from public.orders where id=o)<>1 or
 (private.tux_ops_presence_command_status_v1(phone_auth,phone,bd,presence,repeat('b',64),cmd)->>'state')<>'ACKNOWLEDGED'
 then raise exception 'Canonical mutation, journal and acknowledgment not atomic';end if;
 begin perform private.tux_ops_materialize_ready_v1(a,d,bd,epoch,env,repeat('c',64),plan);raise exception 'Changed digest replay accepted';
 exception when raise_exception then if sqlerrm<>'TUX_PROTOCOL_CONFLICT' then raise;end if;end;
 if private.tux_ops_presence_read_ready_v1(phone_auth,phone,bd,presence,repeat('b',64),o)->>'readyForPickup'<>'true' then raise exception 'Canonical Ready projection stale';end if;
 if prior_finance is distinct from (select coalesce(jsonb_agg(to_jsonb(f) order by f.id),'[]') from public.finance_movements f where shop_id=s)
 or prior_payments is distinct from (select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]') from public.payments p where shop_id=s)
 or prior_inventory is distinct from (select coalesce(jsonb_agg(to_jsonb(i) order by i.id),'[]') from public.inventory_movements i where shop_id=s) then raise exception 'Ready altered payment, finance or stock';end if;
 if to_regprocedure('private.read_tux_online_order_public_status_v1(uuid)') is not null then
   if private.read_tux_online_order_public_status_v1(req)->>'status'<>'READY_FOR_PICKUP' then raise exception 'Customer tracking not updated';end if;
 end if;
 if has_function_privilege('service_role','private.tux_ops_materialize_ready_v1(uuid,uuid,uuid,bigint,jsonb,text,jsonb)','execute') then raise exception 'Stage exposed';end if;
end $pickup_test$;
select 'PASS private PIN candidates/rate-limited verified presence and scoped canonical Ready read';
rollback;
