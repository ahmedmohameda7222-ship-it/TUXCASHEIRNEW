-- Disposable fixture: atomic receipt acceptance, stale close, receipt replay.
begin;
do $test$
declare
  b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
  d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); bd uuid:=gen_random_uuid();
  ot uuid:=gen_random_uuid(); method uuid:=gen_random_uuid(); o uuid:=gen_random_uuid();
  payment uuid:=gen_random_uuid(); expense uuid:=gen_random_uuid(); rec uuid:=gen_random_uuid();
  canonical_rec_event uuid:=gen_random_uuid(); close_event uuid:=gen_random_uuid(); wrong_event uuid:=gen_random_uuid();
  stamp timestamptz:=now()-interval '10 minutes'; env jsonb; plan jsonb; row_data jsonb;
begin
  insert into public.businesses(id,name) values(b,'End Day Fence QA');
  insert into public.shops(id,name) values(s,'End Day Fence QA');
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into auth.users(id) values(a);
  insert into public.shop_memberships(id,shop_id,auth_user_id,role,active)
    values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
  insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA device',a,true);
  insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA Worker','fake',true);
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
    values(bd,s,'OPEN',stamp,w,1);
  insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0);
  insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order)
    values(method,s,'Cash','CASH',true,true,0);
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
    operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
    items_subtotal_minor,discount_minor,total_minor,created_at,updated_at,operational_revision,done_at)
    values(o,s,bd,1,'fence-940','POS','DONE',w,'QA Worker',ot,'Take Away','TAKE_AWAY',
      94000,0,94000,stamp,stamp+interval '1 minute',1,stamp+interval '1 minute');
  insert into public.payments(id,shop_id,order_id,part_index,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,
    allocated_minor,received_minor,change_minor,created_at)
    values(payment,s,o,1,method,'Cash','CASH',94000,100000,6000,stamp);

  -- Use the real materializer, not only the guard's helper. Failed receipt
  -- insertion must roll back a stale reconciliation header and lines.
  env:=jsonb_build_object('eventId',wrong_event,'shopId',s,'businessDayId',bd,'aggregateType','RECONCILIATION',
    'aggregateId',rec,'idempotencyKey','wrong-reconcile','eventType','RECONCILIATION_RECORDED',
    'payloadVersion',1,'payload',jsonb_build_object('eventType','RECONCILIATION_RECORDED'),'createdAt',stamp);
  plan:=jsonb_build_object('eventId',wrong_event,'shopId',s,'idempotencyKey','wrong-reconcile',
    'eventType','RECONCILIATION_RECORDED','mutations',jsonb_build_array(
      jsonb_build_object('table','reconciliations','mode','UPSERT','conflictColumns',jsonb_build_array('id'),
        'row',jsonb_build_object('id',rec,'shop_id',s,'business_day_id',bd,'created_by_worker_id',w,'created_at',stamp)),
      jsonb_build_object('table','reconciliation_lines','mode','UPSERT',
        'conflictColumns',jsonb_build_array('reconciliation_id','payment_method_id'),
        'row',jsonb_build_object('id',null,'shop_id',s,'reconciliation_id',rec,'payment_method_id',method,
          'payment_method_label_snapshot','Cash','logic_type_snapshot','CASH','expected_minor',0,'actual_minor',0,'difference_minor',0))));
  begin
    perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan);
    raise exception 'Expected stale zero reconciliation refusal';
  exception when raise_exception then
    if sqlerrm<>'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:expected_amount' then raise; end if;
  end;
  if exists(select 1 from public.reconciliations where id=rec)
    or exists(select 1 from public.operations_sync_event_receipts where event_id=wrong_event) then
    raise exception 'Rejected reconciliation was partly committed'; end if;

  env:=env||jsonb_build_object('eventId',canonical_rec_event,'idempotencyKey','correct-reconcile');
  plan:=plan||jsonb_build_object('eventId',canonical_rec_event,'idempotencyKey','correct-reconcile');
  plan:=jsonb_set(jsonb_set(plan,'{mutations,1,row,expected_minor}','94000'),'{mutations,1,row,actual_minor}','94000');
  if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan)<>'APPLIED'
    or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan)<>'REPLAY' then
    raise exception 'Correct EGP940 reconciliation did not apply/replay'; end if;

  env:=jsonb_build_object('eventId',close_event,'shopId',s,'businessDayId',bd,'aggregateType','BUSINESS_DAY',
    'aggregateId',bd,'idempotencyKey','close-940','eventType','BUSINESS_DAY_CLOSED',
    'payloadVersion',1,'payload',jsonb_build_object('eventType','BUSINESS_DAY_CLOSED'),'createdAt',stamp+interval '5 minutes');
  row_data:=jsonb_build_object('id',bd,'shop_id',s,'status','CLOSED','started_at',stamp,'started_by_worker_id',w,
    'ended_at',stamp+interval '5 minutes','ended_by_worker_id',w,'last_allocated_display_order_no',1);
  plan:=jsonb_build_object('eventId',close_event,'shopId',s,'idempotencyKey','close-940','eventType','BUSINESS_DAY_CLOSED',
    'mutations',jsonb_build_array(jsonb_build_object('table','business_days','mode','UPDATE',
      'conflictColumns',jsonb_build_array('id'),'row',row_data,
      'guard',jsonb_build_object('kind','STATE_RANK','column','status','incomingStatus','CLOSED','rank',jsonb_build_object('OPEN',0,'CLOSED',1)))));

  -- A valid close must work and replay exactly. Roll the test subtransaction
  -- back to simulate a different writer changing cash before close.
  begin
    if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'APPLIED'
      or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'REPLAY' then
      raise exception 'Valid close did not apply/replay'; end if;
    if (select status from public.business_days where id=bd)<>'CLOSED' then raise exception 'Day stayed open'; end if;
    raise exception 'ROLLBACK_VALID_CLOSE_PROOF';
  exception when raise_exception then if sqlerrm<>'ROLLBACK_VALID_CLOSE_PROOF' then raise; end if; end;

  -- An intervening expense changes canonical expected Cash from 940 to 930.
  -- The original accepted reconciliation stays intact; the close cannot be
  -- acknowledged, and no new day or replacement count is fabricated.
  insert into public.expenses(id,shop_id,business_day_id,kind,description,amount_minor,paid_from,
    created_by_worker_id,created_at,updated_at)
    values(expense,s,bd,'MANUAL','Cash expense QA',1000,'CASH',w,stamp+interval '2 minutes',stamp+interval '2 minutes');
  begin
    perform public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan);
    raise exception 'Expected intervening expense to block close';
  exception when raise_exception then
    if sqlerrm<>'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:expected_amount' then raise; end if;
  end;
  if (select status from public.business_days where id=bd)<>'OPEN'
    or exists(select 1 from public.operations_sync_event_receipts where event_id=close_event)
    or (select expected_minor from public.reconciliation_lines where reconciliation_id=rec)<>94000
    or not exists(select 1 from public.operations_sync_event_receipts where event_id=canonical_rec_event) then
    raise exception 'Stale close changed canonical financial history'; end if;

  -- Soft deletion removes the expense from current expectation. New close
  -- may now match the original accepted reconciliation and converge normally.
  update public.expenses set deleted_at=stamp+interval '3 minutes',deleted_by_worker_id=w,
    lifecycle_revision=1 where id=expense;
  if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'APPLIED'
    or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('c',64),plan)<>'REPLAY' then
    raise exception 'Exact close failed after canonical state matched again'; end if;
  -- New financial events cannot silently amend the already-closed day.
  -- The owner-reviewed late-event workflow is distinct.
  begin
    perform public.ingest_tux_operations_materialization_v1(a,d,
      env||jsonb_build_object('eventId',wrong_event,'idempotencyKey','late-expense','eventType','EXPENSE_CREATED'),
      repeat('d',64),plan||jsonb_build_object('eventId',wrong_event,'idempotencyKey','late-expense','eventType','EXPENSE_CREATED'));
    raise exception 'Expected late ordinary event rejection';
  exception when raise_exception then
    if sqlerrm<>'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:day_already_closed' then raise; end if;
  end;
  raise notice 'PASS EGP940, stale zero count rolls back, correct close/replay, intervening expense blocks close atomically, soft-delete exact retry, no late ordinary financial mutation';
end
$test$;
rollback;
