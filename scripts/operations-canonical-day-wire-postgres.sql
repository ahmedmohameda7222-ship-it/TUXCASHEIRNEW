-- Exercise real SQL summary of the actual restart sequence through canonical
-- materialization. Keep all fixture state in a rollback transaction.
begin;
create temp table canonical_wire_samples (label text primary key, snapshot jsonb);
do $wire$
declare
  s uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); w uuid:=gen_random_uuid();
  old_day uuid:=gen_random_uuid(); new_day uuid:=gen_random_uuid(); ws uuid:=gen_random_uuid();
  ev uuid:=gen_random_uuid(); rec uuid:=gen_random_uuid(); method uuid:=gen_random_uuid();
  env jsonb; plan jsonb; row_data jsonb; snap jsonb;
  started timestamptz:='2026-12-27T23:43:08.890Z'; ended timestamptz:='2026-12-27T23:58:00.123Z';
begin
  insert into public.shops(id,name) values(s,'Canonical wire QA');
  insert into auth.users(id) values(a);
  insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
  insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'Canonical wire device',a,true);
  insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA worker','not-a-real-pin',true);
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,ended_at,ended_by_worker_id,last_allocated_display_order_no)
  values(old_day,s,'CLOSED',started-interval '2 hours',w,started-interval '1 hour',w,0);
  snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,old_day);
  if snap->'openDayId' is distinct from 'null'::jsonb or snap->>'localDayStatus' is distinct from 'CLOSED' or snap->'snapshot' is distinct from 'null'::jsonb then
    raise exception 'Prior closed day does not produce a canonical idle state';
  end if;
  insert into canonical_wire_samples values('previous_closed',snap);

  -- Real materialization RPC, not fabricated server response or mock.
  row_data:=jsonb_build_object('id',new_day,'shop_id',s,'status','OPEN','started_at',started,'started_by_worker_id',w,'ended_at',null,'ended_by_worker_id',null,'last_allocated_display_order_no',0);
  env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',new_day,'aggregateType','BUSINESS_DAY','aggregateId',new_day,'idempotencyKey',ev::text,'eventType','BUSINESS_DAY_STARTED','payloadVersion',1,'createdAt',started,'payload',jsonb_build_object('eventType','BUSINESS_DAY_STARTED'));
  plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey',ev::text,'eventType','BUSINESS_DAY_STARTED','mutations',jsonb_build_array(jsonb_build_object('table','business_days','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',row_data,'guard',null)));
  if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('a',64),plan)<>'APPLIED' then raise exception 'Canonical new day start failed';end if;
  ev:=gen_random_uuid();
  row_data:=jsonb_build_object('id',ws,'shop_id',s,'business_day_id',new_day,'worker_id',w,'device_id',d,'started_at',started,'ended_at',null);
  env:=jsonb_build_object('eventId',ev,'shopId',s,'businessDayId',new_day,'aggregateType','WORKER_SESSION','aggregateId',ws,'idempotencyKey',ev::text,'eventType','WORKER_SIGNED_IN','payloadVersion',1,'createdAt',started,'payload',jsonb_build_object('eventType','WORKER_SIGNED_IN'));
  plan:=jsonb_build_object('eventId',ev,'shopId',s,'idempotencyKey',ev::text,'eventType','WORKER_SIGNED_IN','mutations',jsonb_build_array(jsonb_build_object('table','worker_sessions','mode','UPSERT','conflictColumns','["id"]'::jsonb,'row',row_data,'guard',null)));
  if public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan)<>'APPLIED' or public.ingest_tux_operations_materialization_v1(a,d,env,repeat('b',64),plan)<>'REPLAY' then raise exception 'Canonical new worker sign in failed or duplicated';end if;
  snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,new_day);
  if snap->>'openWorkerCount' is distinct from '1' or snap#>'{snapshot,orders}' is distinct from '[]'::jsonb or snap#>'{snapshot,expenses}' is distinct from '[]'::jsonb
    or snap#>'{snapshot,sessions,0,endedAt}' is distinct from 'null'::jsonb or snap#>>'{snapshot,sessions,0,deviceId}' is distinct from d::text
    or snap#>>'{snapshot,sessions,0,startedAt}' is distinct from '2026-12-27T23:43:08.890Z' or snap#>>'{openDay,startedAt}' is distinct from '2026-12-27T23:43:08.890Z' then
    raise exception 'Canonical active session wire timestamp/identity mismatch: %',snap;
  end if;
  if snap::text like '%not-a-real-pin%' or snap#>>'{snapshot,fingerprint}' is distinct from public.read_tux_operations_business_day_snapshot_v3(a,d,new_day)#>>'{snapshot,fingerprint}' then raise exception 'Snapshot fingerprint or secrecy failure';end if;
  insert into canonical_wire_samples values('new_active_worker',snap);

  -- Relational historical closed-session and reconciliation dates also enter
  -- the strict parser; preserve null semantics and exact milliseconds.
  update public.worker_sessions set ended_at=ended where id=ws;
  insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(method,s,'Cash','CASH',true,true,0);
  insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at) values(rec,s,new_day,w,ended);
  insert into public.reconciliation_lines(id,shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor) values(gen_random_uuid(),s,rec,method,'Cash','CASH',0,0,0);
  snap:=public.read_tux_operations_business_day_snapshot_v3(a,d,new_day);
  if snap->>'openWorkerCount' is distinct from '0' or snap#>>'{snapshot,sessions,0,endedAt}' is distinct from '2026-12-27T23:58:00.123Z' or snap#>>'{snapshot,reconciliation,createdAt}' is distinct from '2026-12-27T23:58:00.123Z' then raise exception 'Canonical historical session/reconciliation wire mismatch';end if;
  insert into canonical_wire_samples values('historical_session_and_reconciliation',snap);
  raise notice 'PASS: prior CLOSED state → real new-day/start worker receipts → canonical UTC-millisecond Z records, exact replay, no duplicate, historical session/reconciliation';
end $wire$;
select jsonb_build_object('label',label,'snapshot',snapshot) from canonical_wire_samples order by label;
rollback;
