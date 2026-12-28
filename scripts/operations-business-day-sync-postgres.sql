
insert into auth.users(id) values ('54000000-0000-4000-8000-000000000001');
insert into public.shops(id,name) values ('52000000-0000-4000-8000-000000000001','Test shop');
insert into public.workers(id,shop_id,display_name,pin_hash)
 values ('53000000-0000-4000-8000-000000000001','52000000-0000-4000-8000-000000000001','Worker','hash');
insert into public.shop_memberships(id,shop_id,auth_user_id,role)
 values (gen_random_uuid(),'52000000-0000-4000-8000-000000000001','54000000-0000-4000-8000-000000000001','OPERATIONS_DEVICE');
insert into public.devices(id,shop_id,label,auth_user_id)
 values ('55000000-0000-4000-8000-000000000001','52000000-0000-4000-8000-000000000001','Browser','54000000-0000-4000-8000-000000000001');
-- Separate browser identity, same authorized shop: cannot create a second OPEN day.
insert into auth.users(id) values ('54000000-0000-4000-8000-000000000002');
insert into public.shop_memberships(id,shop_id,auth_user_id,role)
values (gen_random_uuid(),'52000000-0000-4000-8000-000000000001',
 '54000000-0000-4000-8000-000000000002','OPERATIONS_DEVICE');
insert into public.devices(id,shop_id,label,auth_user_id)
values ('55000000-0000-4000-8000-000000000002',
 '52000000-0000-4000-8000-000000000001','Incognito',
 '54000000-0000-4000-8000-000000000002');

insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id)
 values ('56000000-0000-4000-8000-000000000001','52000000-0000-4000-8000-000000000001','OPEN','2026-10-10T09:00:00Z','53000000-0000-4000-8000-000000000001');

create function pg_temp.test_rpc(p_event uuid,p_type text,p_day uuid,p_table text,p_row jsonb,p_mode text default 'UPSERT',p_other_device boolean default false)
returns text language plpgsql as $body$
declare s uuid:='52000000-0000-4000-8000-000000000001'; env jsonb; plan jsonb;
begin
 env:=jsonb_build_object('eventId',p_event,'shopId',s,'businessDayId',p_day,
   'aggregateType','TEST','aggregateId',p_day,'eventType',p_type,'idempotencyKey',p_event::text,
   'payloadVersion',1,'payload',jsonb_build_object('eventType',p_type),'createdAt','2026-10-10T09:00:00Z');
 if p_type = 'ORDER_PLACED' then
   env := jsonb_set(env||jsonb_build_object('aggregateType','ORDER','aggregateId',p_row->>'id'),'{payload}',jsonb_build_object(
     'eventType',p_type,'configurationVersion',1,
     'order',jsonb_build_object('id',p_row->>'id','items',jsonb_build_array(
       jsonb_build_object('productId','58000000-0000-4000-8000-000000000010',
         'quantity',1,'modifiers','[]'::jsonb,'comboBeverages','[]'::jsonb))),
     'inventoryMovements','[]'::jsonb));
 end if;
 plan:=jsonb_build_object('eventId',p_event,'shopId',s,'eventType',p_type,'idempotencyKey',p_event::text,
   'mutations',jsonb_build_array(jsonb_build_object('table',p_table,'mode',p_mode,
     'conflictColumns',jsonb_build_array('id'),'row',p_row,'guard',
     case when p_mode='UPDATE' then '{"kind":"STATE_RANK","column":"status","incomingStatus":"CLOSED","rank":{"OPEN":0,"CLOSED":1}}'::jsonb else null end)));
 -- The business-day fixture historically supplied only the header, although
 -- its envelope described an item. Materialize the immutable item as well:
 -- the new subtotal fence must not accept synthetic missing line facts.
 if p_type='ORDER_PLACED' then
   plan:=jsonb_set(plan,'{mutations}',(plan->'mutations')||jsonb_build_array(
     jsonb_build_object('table','order_items','mode','UPSERT','conflictColumns','["id"]'::jsonb,
       'row',jsonb_build_object('id',p_event,'shop_id',s,'order_id',p_row->>'id',
         'product_id','58000000-0000-4000-8000-000000000010','product_name_snapshot','Fixture product',
         'unit_price_minor',(p_row->>'items_subtotal_minor')::bigint,'quantity',1,'line_position',0)),
     jsonb_build_object('table','payments','mode','UPSERT','conflictColumns','["id"]'::jsonb,
       'row',jsonb_build_object('id',p_event,'shop_id',s,'order_id',p_row->>'id','part_index',1,
         'payment_method_id','58000000-0000-4000-8000-000000000012','payment_method_label_snapshot','Fixture payment',
         'logic_type_snapshot','DIGITAL','allocated_minor',(p_row->>'total_minor')::bigint,
         'received_minor',null,'change_minor',null,'created_at',p_row->>'created_at'))));
 end if;
 return public.ingest_tux_operations_materialization_v1(
  case when p_other_device then '54000000-0000-4000-8000-000000000002'::uuid
       else '54000000-0000-4000-8000-000000000001'::uuid end,
  case when p_other_device then '55000000-0000-4000-8000-000000000002'::uuid
       else '55000000-0000-4000-8000-000000000001'::uuid end,env,repeat('a',64),plan);
end $body$;

do $body$
declare s uuid:='52000000-0000-4000-8000-000000000001';
 w uuid:='53000000-0000-4000-8000-000000000001';
 d1 uuid:='56000000-0000-4000-8000-000000000001';
 d2 uuid:='56000000-0000-4000-8000-000000000002';
 row jsonb; err text;
begin
 row:=jsonb_build_object('id',d2,'shop_id',s,'status','OPEN',
    'started_at','2026-10-11T09:00:00Z','started_by_worker_id',w,
    'ended_at',null,'ended_by_worker_id',null,'last_allocated_display_order_no',0);
 begin
  perform pg_temp.test_rpc('60000000-0000-4000-8000-000000000001','BUSINESS_DAY_STARTED',d2,'business_days',row);
  raise exception 'Expected two OPEN days conflict';
 exception when others then
  get stacked diagnostics err=MESSAGE_TEXT;
  if err not like 'TUX_BUSINESS_DAY_OPEN_CONFLICT:%' then
    raise exception 'Expected typed OPEN conflict, got %',err;
  end if;
 end;
 row:=jsonb_build_object('id','59000000-0000-4000-8000-000000000001',
  'shop_id',s,'business_day_id',d2,'worker_id',w,'started_at','2026-10-11T09:02:00Z','ended_at',null);
 begin
  perform pg_temp.test_rpc('60000000-0000-4000-8000-000000000002','WORKER_SIGNED_IN',d2,'worker_sessions',row);
  raise exception 'Expected missing business-day dependency';
 exception when others then
  get stacked diagnostics err=MESSAGE_TEXT;
  if err not like 'TUX_BUSINESS_DAY_DEPENDENCY_MISSING:%' then
    raise exception 'Expected typed business-day FK dependency, got %',err;
  end if;
 end;
 if (select count(*) from public.business_days where shop_id=s and status='OPEN')<>1
   or (select count(*) from public.worker_sessions)<>0
   or (select count(*) from public.operations_sync_event_receipts)<>0 then
   raise exception 'Failed event wrote partial mutations or receipts';
 end if;
 raise notice 'PASS: real materialization RPC typed day conflicts and atomic rollback';
end $body$;

-- Exercise recovery through the same actual RPC: offline End Day reaches the
-- server first, then the immutable new-day, worker-session and Order events.
insert into public.operations_configuration_snapshots(shop_id,version,bundle_json)
values (
 '52000000-0000-4000-8000-000000000001',1,
 '{"snapshot":{"products":[{"id":"58000000-0000-4000-8000-000000000010","isCombo":false}],"modifiers":[],"productModifierLinks":[],"comboBeverageOptions":[],"recipeLines":[]}}'::jsonb
);
insert into public.order_types(id,shop_id,name,behavior,sort_order)
values ('57000000-0000-4000-8000-000000000001','52000000-0000-4000-8000-000000000001',
        'Take Away','TAKE_AWAY',0);
insert into public.menu_categories(id,shop_id,slug,name,sort_order,active)
values ('58000000-0000-4000-8000-000000000011','52000000-0000-4000-8000-000000000001','day-fixture','Day fixture',0,true);
insert into public.products(id,shop_id,category_id,slug,name,price_minor,family,active,sold_out,is_combo,sort_order,best_seller)
values ('58000000-0000-4000-8000-000000000010','52000000-0000-4000-8000-000000000001','58000000-0000-4000-8000-000000000011',
 'day-fixture-product','Fixture product',100,'TUX',true,false,false,0,false);
insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order)
values ('58000000-0000-4000-8000-000000000012','52000000-0000-4000-8000-000000000001','Fixture payment','DIGITAL',true,true,0);

do $body$
declare
 s uuid := '52000000-0000-4000-8000-000000000001';
 w uuid := '53000000-0000-4000-8000-000000000001';
 d1 uuid := '56000000-0000-4000-8000-000000000001';
 d2 uuid := '56000000-0000-4000-8000-000000000002';
 d3 uuid := '56000000-0000-4000-8000-000000000003';
 row jsonb;
 receipt_count integer;
 message text;
begin
  if (select openDayId from (select
    public.read_tux_operations_open_business_day_v1(
      '54000000-0000-4000-8000-000000000001',
      '55000000-0000-4000-8000-000000000001'
    ) ->> 'openDayId' as openDayId) x) <> d1::text then
      raise exception 'Canonical day read did not return exact OPEN identity';
  end if;
  row := jsonb_build_object('id',d1,'shop_id',s,'status','CLOSED',
    'started_at','2026-10-10T09:00:00Z','started_by_worker_id',w,
    'ended_at','2026-10-10T18:00:00Z','ended_by_worker_id',w,
    'last_allocated_display_order_no',0);
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000003','BUSINESS_DAY_CLOSED',d1,'business_days',row,'UPDATE') <> 'APPLIED' then
    raise exception 'Original offline End Day was not materialized';
  end if;
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000003','BUSINESS_DAY_CLOSED',d1,'business_days',row,'UPDATE') <> 'REPLAY' then
    raise exception 'Original End Day receipt did not replay';
  end if;
  if (select status from public.business_days where id=d1) <> 'CLOSED' then
    raise exception 'Original canonical day stayed OPEN';
  end if;
  row := jsonb_build_object('id',d2,'shop_id',s,'status','OPEN',
    'started_at','2026-10-11T09:00:00Z','started_by_worker_id',w,
    'ended_at',null,'ended_by_worker_id',null,
    'last_allocated_display_order_no',0);
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000004','BUSINESS_DAY_STARTED',d2,'business_days',row) <> 'APPLIED' then
    raise exception 'New day failed after End Day';
  end if;
  row := jsonb_build_object('id','59000000-0000-4000-8000-000000000001',
    'shop_id',s,'business_day_id',d2,'worker_id',w,
    'started_at','2026-10-11T09:02:00Z','ended_at',null);
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000005','WORKER_SIGNED_IN',d2,'worker_sessions',row) <> 'APPLIED' then
    raise exception 'Worker session did not recover after day dependency';
  end if;
  row := jsonb_build_object('id','58000000-0000-4000-8000-000000000001',
    'shop_id',s,'business_day_id',d2,'display_order_no',1,
    'idempotency_key','new-day-order-1','source','POS','status','ACTIVE',
    'operator_worker_id',w,'operator_name_snapshot','Worker',
    'order_type_id','57000000-0000-4000-8000-000000000001',
    'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY',
    'items_subtotal_minor',100,'discount_minor',0,'total_minor',100,
    'created_at','2026-10-11T09:03:00Z','updated_at','2026-10-11T09:03:00Z');
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000006','ORDER_PLACED',d2,'orders',row) <> 'APPLIED' then
    raise exception 'Canonical Order failed after worker-session dependency';
  end if;
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000006','ORDER_PLACED',d2,'orders',row) <> 'REPLAY' then
    raise exception 'Canonical Order replay failed';
  end if;
  if (select count(*) from public.orders where business_day_id=d2 and shop_id=s) <> 1 then
    raise exception 'Admin canonical Order visibility / identity invariant violated';
  end if;
  begin
    row := jsonb_build_object('id',d3,'shop_id',s,'status','OPEN',
      'started_at','2026-10-12T09:00:00Z','started_by_worker_id',w,
      'ended_at',null,'ended_by_worker_id',null,'last_allocated_display_order_no',0);
    perform pg_temp.test_rpc('60000000-0000-4000-8000-000000000007','BUSINESS_DAY_STARTED',d3,'business_days',row,'UPSERT',true);
    raise exception 'Expected other browser duplicate OPEN conflict';
  exception when others then
    get stacked diagnostics message = MESSAGE_TEXT;
    if message not like 'TUX_BUSINESS_DAY_OPEN_CONFLICT:%' then raise exception 'Cross-device day fence lost: %',message; end if;
  end;
  select count(*) into receipt_count from public.operations_sync_event_receipts where shop_id=s;
  if receipt_count <> 4 then raise exception 'Incorrect exactly-once receipt count: %',receipt_count; end if;
  if (select count(*) from public.business_days where shop_id=s and status='OPEN') <> 1 then
    raise exception 'Duplicate canonical OPEN days';
  end if;
  raise notice 'PASS: End Day recovery, authenticated canonical read, reopen, worker session, Order persistence/replay, Incognito conflict';
end $body$;

-- Read the exact local day status after an authorized development Force End Day,
-- without trusting the browser as shop authority or inventing a replacement day.
do $body$
declare
  d1 uuid := '56000000-0000-4000-8000-000000000001';
  d2 uuid := '56000000-0000-4000-8000-000000000002';
  payload jsonb;
begin
  payload := public.read_tux_operations_business_day_state_v2(
    '54000000-0000-4000-8000-000000000002',
    '55000000-0000-4000-8000-000000000002',
    d1
  );
  if payload ->> 'localDayStatus' is distinct from 'CLOSED'
    or payload ->> 'openDayId' is distinct from d2::text
    or payload -> 'openDay' ->> 'id' is distinct from d2::text
    or payload ->> 'openWorkerCount' is distinct from '1' then
    raise exception 'Canonical recovery did not return CLOSED local identity and resumed OPEN day: %', payload;
  end if;

  payload := public.read_tux_operations_business_day_state_v2(
    '54000000-0000-4000-8000-000000000001',
    '55000000-0000-4000-8000-000000000001',
    '56000000-0000-4000-8000-000000000099'
  );
  if payload ->> 'localDayStatus' is not null then
    raise exception 'Unknown offline Business Day was incorrectly reported closed';
  end if;
  raise notice 'PASS: canonical day resume, forced-closed browser recovery and unknown offline day';
end $body$;

-- Two DISTINCT workers must be able to remain signed in across distinct
-- browsers on a single canonical day; otherwise last-worker Sign Out can
-- never observe openWorkerCount=2 despite the UI rule.
insert into public.workers(id,shop_id,display_name,pin_hash)
values ('53000000-0000-4000-8000-000000000002',
        '52000000-0000-4000-8000-000000000001','Second worker','hash');

do $body$
declare
  s uuid := '52000000-0000-4000-8000-000000000001';
  d2 uuid := '56000000-0000-4000-8000-000000000002';
  second_worker uuid := '53000000-0000-4000-8000-000000000002';
  row jsonb;
  snapshot jsonb;
begin
  row := jsonb_build_object(
    'id','59000000-0000-4000-8000-000000000002',
    'shop_id',s,'business_day_id',d2,'worker_id',second_worker,
    'started_at','2026-10-11T09:05:00Z','ended_at',null
  );
  if pg_temp.test_rpc('60000000-0000-4000-8000-000000000008',
      'WORKER_SIGNED_IN',d2,'worker_sessions',row,'UPSERT',true) <> 'APPLIED' then
    raise exception 'Second concurrent worker could not sign in';
  end if;
  snapshot := public.read_tux_operations_business_day_state_v2(
    '54000000-0000-4000-8000-000000000001',
    '55000000-0000-4000-8000-000000000001',d2
  );
  if (snapshot ->> 'openWorkerCount') <> '2' then
    raise exception 'Two distinct workers were not counted: %', snapshot;
  end if;
  raise notice 'PASS: cross-browser distinct worker sessions share the canonical OPEN day';
end $body$;

-- One worker may operate from many authorized browser/device sessions. Final-worker
-- routing must count the durable open sessions, not distinct worker identities,
-- otherwise any one of 100 same-worker browsers is incorrectly treated as final.
do $body$
declare
  s uuid := '52000000-0000-4000-8000-000000000001';
  d2 uuid := '56000000-0000-4000-8000-000000000002';
  w uuid := '53000000-0000-4000-8000-000000000001';
  n integer;
  row jsonb;
  snapshot jsonb;
begin
  -- The first same-worker session already exists; add 99 more, plus the distinct
  -- worker from the preceding acceptance case, for 101 total open sessions.
  for n in 1..99 loop
    row := jsonb_build_object(
      'id', md5('same-worker-session-' || n::text)::uuid,
      'shop_id', s,
      'business_day_id', d2,
      'worker_id', w,
      'started_at', '2026-10-11T10:00:00Z'::timestamptz + n * interval '1 second',
      'ended_at', null
    );
    if pg_temp.test_rpc(
      md5('same-worker-event-' || n::text)::uuid,
      'WORKER_SIGNED_IN', d2, 'worker_sessions', row, 'UPSERT', true
    ) <> 'APPLIED' then
      raise exception 'Same-worker session % could not sign in', n;
    end if;
  end loop;
  snapshot := public.read_tux_operations_business_day_state_v2(
    '54000000-0000-4000-8000-000000000001',
    '55000000-0000-4000-8000-000000000001', d2
  );
  if (snapshot ->> 'openWorkerCount') <> '101' then
    raise exception 'Expected 101 open sessions across repeated worker/device logins, got %', snapshot;
  end if;
  raise notice 'PASS: 100 same-worker browser sessions plus a second worker share one canonical day';
end $body$;

-- Exit classification is a single server-side critical section. Two browsers
-- cannot both observe "another session" and then independently leave the day
-- orphaned OPEN with zero sessions. A crashed session can expire, while a
-- resumed browser is authoritatively fenced by its immediate heartbeat.
do $body$
declare
  s uuid := '52000000-0000-4000-8000-000000000001';
  d2 uuid := '56000000-0000-4000-8000-000000000002';
  w uuid := '53000000-0000-4000-8000-000000000001';
  first_session uuid := '59000000-0000-4000-8000-000000000101';
  final_session uuid := '59000000-0000-4000-8000-000000000102';
  stale_session uuid := '59000000-0000-4000-8000-000000000103';
  race_session uuid := '59000000-0000-4000-8000-000000000104';
  result jsonb;
  close_row jsonb;
  err text;
begin
  update public.worker_sessions
  set ended_at = greatest(started_at, '2026-10-24T13:00:00Z'::timestamptz)
  where business_day_id = d2 and ended_at is null;

  insert into public.worker_sessions(
    id, shop_id, business_day_id, worker_id, device_id, started_at, last_seen_at, ended_at
  ) values
    (first_session, s, d2, w, '55000000-0000-4000-8000-000000000001',
      '2026-10-24T13:01:00Z', clock_timestamp(), null),
    (final_session, s, d2, w, '55000000-0000-4000-8000-000000000002',
      '2026-10-24T13:01:01Z', clock_timestamp(), null);

  result := public.prepare_tux_operations_worker_exit_v1(
    '54000000-0000-4000-8000-000000000001',
    '55000000-0000-4000-8000-000000000001', d2, first_session
  );
  if result ->> 'decision' <> 'SIGNED_OUT'
    or result ->> 'remainingOpenSessionCount' <> '1' then
    raise exception 'First concurrent exit was not atomically signed out: %', result;
  end if;

  result := public.prepare_tux_operations_worker_exit_v1(
    '54000000-0000-4000-8000-000000000001',
    '55000000-0000-4000-8000-000000000001', d2, first_session
  );
  if result ->> 'decision' <> 'SIGNED_OUT'
    or result ->> 'remainingOpenSessionCount' <> '1' then
    raise exception 'Ambiguous committed exit was not idempotent: %', result;
  end if;

  result := public.touch_tux_operations_worker_session_v1(
    '54000000-0000-4000-8000-000000000001',
    '55000000-0000-4000-8000-000000000001', d2, first_session
  );
  if result ->> 'status' <> 'ALREADY_ENDED' then
    raise exception 'Accepted sign-in replay could not settle after exit: %', result;
  end if;

  result := public.prepare_tux_operations_worker_exit_v1(
    '54000000-0000-4000-8000-000000000002',
    '55000000-0000-4000-8000-000000000002', d2, final_session
  );
  if result ->> 'decision' <> 'END_DAY_REQUIRED'
    or result ->> 'remainingOpenSessionCount' <> '0'
    or (select ended_at from public.worker_sessions where id = final_session) is not null then
    raise exception 'Final concurrent exit did not retain its session for End Day: %', result;
  end if;

  insert into public.worker_sessions(
    id, shop_id, business_day_id, worker_id, device_id, started_at, last_seen_at, ended_at
  ) values (
    stale_session, s, d2, w, '55000000-0000-4000-8000-000000000001',
    clock_timestamp() - interval '10 minutes',
    clock_timestamp() - interval '10 minutes', null
  );
  result := public.prepare_tux_operations_worker_exit_v1(
    '54000000-0000-4000-8000-000000000002',
    '55000000-0000-4000-8000-000000000002', d2, final_session
  );
  if result ->> 'decision' <> 'END_DAY_REQUIRED'
    or (select ended_at from public.worker_sessions where id = stale_session) is null then
    raise exception 'Crashed session still blocked the final live browser: %', result;
  end if;

  insert into public.worker_sessions(
    id, shop_id, business_day_id, worker_id, device_id, started_at, last_seen_at, ended_at
  ) values (
    race_session, s, d2, w, '55000000-0000-4000-8000-000000000001',
    clock_timestamp(), clock_timestamp(), null
  );
  close_row := jsonb_build_object(
    'id',d2,'shop_id',s,'status','CLOSED',
    'started_at',(select started_at from public.business_days where id=d2),
    'started_by_worker_id',(select started_by_worker_id from public.business_days where id=d2),
    'ended_at',clock_timestamp(),'ended_by_worker_id',w,
    'last_allocated_display_order_no',(select last_allocated_display_order_no from public.business_days where id=d2)
  );
  begin
    perform pg_temp.test_rpc(
      '60000000-0000-4000-8000-000000000199','BUSINESS_DAY_CLOSED',d2,
      'business_days',close_row,'UPDATE',true
    );
    raise exception 'Concurrent sign-in was not rechecked during End Day';
  exception when others then
    get stacked diagnostics err=MESSAGE_TEXT;
    if position('TUX_BUSINESS_DAY_OTHER_SESSIONS_ACTIVE' in err) = 0 then raise; end if;
  end;
  if (select status from public.business_days where id=d2) <> 'OPEN' then
    raise exception 'Rejected End Day did not roll back atomically';
  end if;
  raise notice 'PASS: atomic idempotent exit, stale recovery and End Day session recheck';
end $body$;

-- Forgotten End Day: use actual canonical ingestion with an overnight sale and
-- a new next-service-morning sale. Delayed legitimate offline data is judged by
-- event creation time rather than time of replay; rejected attempts are atomic.
do $body$
declare s uuid:='52000000-0000-4000-8000-000000000001';
 w uuid:='53000000-0000-4000-8000-000000000001';
 d uuid:='56000000-0000-4000-8000-000000000002';
 row jsonb; receipt_before int; orders_before int; err text;
begin
 if private.business_day_requires_recovery_v1('2026-12-20T10:00:00Z','2026-12-20T22:30:00Z')
   or not private.business_day_requires_recovery_v1('2026-12-20T10:00:00Z','2026-12-21T04:00:00Z')
   or private.business_day_requires_recovery_v1('2026-08-20T10:00:00Z','2026-08-21T02:59:59Z')
   or not private.business_day_requires_recovery_v1('2026-08-20T10:00:00Z','2026-08-21T03:00:00Z')
   or private.business_day_requires_recovery_v1('2026-12-28T00:46:03.354Z','2026-12-28T03:59:59.999Z')
   or not private.business_day_requires_recovery_v1('2026-12-28T00:46:03.354Z','2026-12-28T04:00:00Z')
   or private.business_day_requires_recovery_v1('2026-12-28T04:00:00Z','2026-12-28T10:00:00Z')
   or not private.business_day_requires_recovery_v1('2026-12-27T13:00:00Z','2026-12-29T02:00:00Z') then
   raise exception 'Cairo service boundary differs from application policy';
 end if;
 row:=jsonb_build_object('id','58000000-0000-4000-8000-000000000098',
   'shop_id',s,'business_day_id',d,'display_order_no',98,
   'idempotency_key','strict-overnight-order','source','POS','status','ACTIVE',
   'operator_worker_id',w,'operator_name_snapshot','Worker',
   'order_type_id','57000000-0000-4000-8000-000000000001',
   'order_type_label_snapshot','Take Away','order_type_behavior_snapshot','TAKE_AWAY',
   'items_subtotal_minor',100,'discount_minor',0,'total_minor',100,
   'created_at','2026-10-11T22:30:00Z','updated_at','2026-10-11T22:30:00Z');
 if pg_temp.test_rpc('60000000-0000-4000-8000-000000000198','ORDER_PLACED',d,'orders',row)<>'APPLIED' then
   raise exception 'Legitimate overnight order not materialized';
 end if;
 if pg_temp.test_rpc('60000000-0000-4000-8000-000000000198','ORDER_PLACED',d,'orders',row)<>'REPLAY' then
   raise exception 'Legitimate overnight order did not replay safely';
 end if;
 select count(*) into receipt_before from public.operations_sync_event_receipts where shop_id=s;
 select count(*) into orders_before from public.orders where shop_id=s;
 row:=row||jsonb_build_object('id','58000000-0000-4000-8000-000000000099','display_order_no',99,'idempotency_key','strict-stale-order','created_at','2026-10-12T07:00:00Z','updated_at','2026-10-12T07:00:00Z');
 begin
  perform pg_temp.test_rpc('60000000-0000-4000-8000-000000000299','ORDER_PLACED',d,'orders',row);
  raise exception 'Expected stale business day guard';
 exception when others then
  get stacked diagnostics err=MESSAGE_TEXT;
  if err not like '%TUX_BUSINESS_DAY_RECOVERY_REQUIRED%' then raise exception 'Expected typed stale-day denial, got %',err;end if;
 end;
 if (select count(*) from public.orders where shop_id=s)<>orders_before or
    (select count(*) from public.operations_sync_event_receipts where shop_id=s)<>receipt_before then
   raise exception 'Stale sale wrote order or receipt';
 end if;
 raise notice 'PASS: actual RPC preserves valid overnight delayed event, replay, and rejects stale day atomically';
end $body$;

do $body$
declare s uuid:='52000000-0000-4000-8000-000000000001';
 w uuid:='53000000-0000-4000-8000-000000000001';d uuid:='56000000-0000-4000-8000-000000000002';
 item uuid:=gen_random_uuid(); eid uuid:=gen_random_uuid(); mid uuid:=gen_random_uuid();
begin
 insert into public.inventory_items(id,shop_id,name,unit_label,tracking_mode,active) values(item,s,'Stale guard fixture','PIECE','BULK_MANUAL',true);
 begin
  insert into public.expenses(id,shop_id,business_day_id,kind,description,amount_minor,paid_from,created_by_worker_id,created_at,updated_at)
  values(eid,s,d,'MANUAL','Stale fixture expense',100,'CASH',w,'2026-10-12T07:00:00Z','2026-10-12T07:00:00Z');
  raise exception 'Expected stale expense denial';
 exception when raise_exception then if sqlerrm<>'TUX_BUSINESS_DAY_RECOVERY_REQUIRED' then raise;end if;end;
 begin
  insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,worker_id,idempotency_key,created_at,source_kind)
  values(mid,s,d,item,'BULK_STOCK_RECEIVED',1000000,w,'stale-bulk-guard','2026-10-12T07:00:00Z','OPERATIONS');
  raise exception 'Expected stale bulk receipt denial';
 exception when raise_exception then if sqlerrm<>'TUX_BUSINESS_DAY_RECOVERY_REQUIRED' then raise;end if;end;
 if exists(select 1 from public.expenses where id=eid) or exists(select 1 from public.inventory_movements where id=mid) then raise exception 'Stale expense/bulk effects persisted';end if;
 raise notice 'PASS: new stale manual expense and worker stock receipt denied atomically';
end $body$;
