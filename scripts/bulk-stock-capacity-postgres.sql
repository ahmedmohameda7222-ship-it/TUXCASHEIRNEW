-- Disposable PostgreSQL fixture; execute after all migrations. No production data.
begin;
do $test$
declare
  b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
  a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
  bd uuid:=gen_random_uuid(); item uuid; m uuid; receipt_id uuid; ev uuid;
  stamp timestamptz:=now(); env jsonb; plan jsonb; rowdata jsonb; r jsonb;
begin
  insert into public.businesses(id,name) values(b,'Bulk QA');
  insert into public.shops(id,name,active) values(s,'Bulk QA',true);
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
  insert into auth.users(id) values(a);
  insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
  insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Windows',a,true);
  insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'Worker','fake',true);
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(bd,s,'OPEN',stamp,w);
  r:=public.manage_inventory_definition_v1(e,s,'item.create',null,null,'{"name":"QA bags","unitLabel":"bag","trackingMode":"BULK_MANUAL","lowStockThresholdMicros":0}'::jsonb,'bulk-qa-item');
  if r->>'ok' is distinct from 'true' then raise exception 'item %',r; end if;
  item:=(r->>'entityId')::uuid;
  m:=gen_random_uuid();ev:=gen_random_uuid();
  env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',bd,'idempotencyKey','qa-finish','eventType','INVENTORY_MOVEMENT_RECORDED','payloadVersion',1,'aggregateType','INVENTORY_ITEM','aggregateId',item,'createdAt',stamp,'payload',jsonb_build_object('movement',jsonb_build_object('id',m,'itemId',item,'movementType','BULK_UNIT_FINISHED','quantityDeltaMicros',-1000000)));
  rowdata:=jsonb_build_object('id',m,'shop_id',s,'business_day_id',bd,'inventory_item_id',item,'movement_type','BULK_UNIT_FINISHED','quantity_delta_micros',-1000000,'reserved_delta_micros',0,'worker_id',w,'idempotency_key','qa-finish-movement','source_kind','OPERATIONS','created_at',stamp);
  plan:=jsonb_build_object('eventId',ev,'shopId',s,'eventType','INVENTORY_MOVEMENT_RECORDED','idempotencyKey','qa-finish','mutations',jsonb_build_array(jsonb_build_object('table','inventory_movements','mode','UPSERT','conflictColumns',jsonb_build_array('id'),'row',rowdata)));
  begin perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan);raise exception 'Expected zero stock rejection';exception when raise_exception then if sqlerrm<>'TUX_BULK_STOCK_INSUFFICIENT' then raise;end if;end;
  if exists(select 1 from public.inventory_movements where id=m) or exists(select 1 from public.operations_sync_event_receipts where event_id=ev) then raise exception 'Partial rejected event';end if;
  receipt_id:=gen_random_uuid();
  insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,idempotency_key,source_kind,created_at)
  values(receipt_id,s,bd,item,'BULK_STOCK_RECEIVED',1000000,w,'qa-stock-receipt','OPERATIONS',stamp);
  if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' then raise exception 'Exact depletion not accepted';end if;
  if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'REPLAY' then raise exception 'Exact replay not accepted';end if;
  if (select available_micros from private.inventory_balance_v1(s,item))<>0 then raise exception 'Unexpected balance after replay';end if;
  begin insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,compensates_movement_id,idempotency_key,source_kind,created_at) values(gen_random_uuid(),s,bd,item,'UNDO_BULK_STOCK_RECEIVED',-1000000,w,receipt_id,'qa-receipt-undo','OPERATIONS',stamp);
    raise exception 'Expected receipt Undo rejected after consumption';exception when raise_exception then if sqlerrm<>'TUX_BULK_STOCK_INSUFFICIENT' then raise;end if;end;
  if exists(select 1 from private.inventory_bulk_undo_claims where original_movement_id=receipt_id) then raise exception 'Rejected Undo created a claim';end if;
  insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,compensates_movement_id,idempotency_key,source_kind,created_at) values(gen_random_uuid(),s,bd,item,'UNDO_BULK_UNIT_FINISHED',1000000,w,m,'qa-finish-undo','OPERATIONS',stamp);
  if (select available_micros from private.inventory_balance_v1(s,item))<>1000000 then raise exception 'Positive Undo not accepted';end if;
  insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,compensates_movement_id,idempotency_key,source_kind,created_at) values(gen_random_uuid(),s,bd,item,'UNDO_BULK_STOCK_RECEIVED',-1000000,w,receipt_id,'qa-receipt-undo','OPERATIONS',stamp);
  if (select available_micros from private.inventory_balance_v1(s,item))<>0 then raise exception 'Exact depletion Undo wrong';end if;
  begin insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,compensates_movement_id,idempotency_key,source_kind,created_at) values(gen_random_uuid(),s,bd,item,'UNDO_BULK_STOCK_RECEIVED',-1000000,w,receipt_id,'qa-receipt-undo-duplicate','OPERATIONS',stamp);
    raise exception 'Expected duplicate receipt Undo rejected';exception when raise_exception then if sqlerrm<>'TUX_INVENTORY_BULK_UNDO_MISMATCH' then raise;end if;end;
  raise notice 'PASS: canonical zero rejection, atomic receipt, exact depletion, replay, recovery, Undo capacity and claim rollback, duplicate Undo integrity';
end;$test$;
rollback;
