-- Synthetic isolated database only. Exercises production migration functions, not mock SQL.
do $$
declare
  b uuid := 'b0000000-0000-4000-8000-000000000001';
  shop uuid := 'b0000000-0000-4000-8000-000000000002';
  owner uuid := 'b0000000-0000-4000-8000-000000000003';
  employee uuid := 'b0000000-0000-4000-8000-000000000004';
  worker uuid := 'b0000000-0000-4000-8000-000000000005';
  day_id uuid := 'b0000000-0000-4000-8000-000000000006';
  session_id uuid := 'b0000000-0000-4000-8000-000000000007';
  account uuid := 'b0000000-0000-4000-8000-000000000008';
  unlinked_worker uuid := 'b0000000-0000-4000-8000-000000000009';
  unlinked_session uuid := 'b0000000-0000-4000-8000-000000000010';
  result jsonb;
  payment_id uuid;
  movement_id uuid;
  first_compensation uuid;
  first_end timestamptz;
begin
  if (select count(*) from public.attendance_events where worker_session_id='b1000000-0000-4000-8000-000000000007')<>2 or
     (select count(*) from public.attendance_events where worker_session_id='b1000000-0000-4000-8000-000000000008' and event_type='SESSION_START')<>1 or
     (select count(*) from public.attendance_events where worker_session_id='b1000000-0000-4000-8000-000000000008' and event_type='SESSION_END')<>0 or
     not exists(select 1 from public.attendance_corrections where attendance_event_id='b1000000-0000-4000-8000-000000000009') then
    raise exception 'Historical attendance backfill failed or fabricated an open-session end';end if;
  if has_function_privilege('anon','public.set_employee_compensation_v2(uuid,uuid,uuid,text,bigint,date,integer,text)','EXECUTE')
     or has_function_privilege('authenticated','public.set_employee_compensation_v2(uuid,uuid,uuid,text,bigint,date,integer,text)','EXECUTE') then
    raise exception 'Compensation write RPC exposed to browser clients';end if;
  insert into public.businesses(id,name) values(b,'Synthetic pay fixture');
  insert into public.shops(id,name,active) values(shop,'Synthetic Maadi',true);
  insert into public.business_shops(business_id,shop_id) values(b,shop);
  insert into public.business_employees(id,business_id,display_name,role,pin_lookup_hash,pin_hash,active)
  values (owner,b,'Test owner','OWNER',repeat('1',64),'pbkdf2-sha256$210000$11111111111111111111111111111111$1111111111111111111111111111111111111111111111111111111111111111',true),
    (employee,b,'Test worker','STAFF',repeat('2',64),'pbkdf2-sha256$210000$22222222222222222222222222222222$2222222222222222222222222222222222222222222222222222222222222222',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,employee,shop);
  insert into public.workers(id,shop_id,display_name,pin_hash,active,pin_lookup_hash)
  values(worker,shop,'Test worker','pbkdf2-sha256$210000$22222222222222222222222222222222$2222222222222222222222222222222222222222222222222222222222222222',true,repeat('2',64)),
        (unlinked_worker,shop,'Legacy worker','pbkdf2-sha256$210000$33333333333333333333333333333333$3333333333333333333333333333333333333333333333333333333333333333',true,repeat('3',64));
  insert into public.employee_worker_links(business_id,employee_id,shop_id,worker_id,linked_by_employee_id,link_command_id)
  values(b,employee,shop,worker,owner,'payroll-fixture-link');
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
  values(day_id,shop,'OPEN','2026-02-28T18:00:00Z',worker,0);
  insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,started_at,ended_at)
  values(session_id,shop,day_id,worker,'2026-02-28T21:00:00Z',null);
  if (select count(*) from public.attendance_events where worker_session_id=session_id and event_type='SESSION_START' and employee_id=employee)<>1 then
    raise exception 'Canonical Operations sign-in is not automatically projected'; end if;
  update public.worker_sessions set last_seen_at='2026-02-28T22:30:00Z' where id=session_id;
  if (select count(*) from public.attendance_events where worker_session_id=session_id)<>1 then
    raise exception 'Heartbeat must not duplicate attendance';end if;
  update public.worker_sessions set ended_at='2026-03-01T04:30:00Z' where id=session_id;
  if (select count(*) from public.attendance_events where worker_session_id=session_id)<>2 then
    raise exception 'Canonical sign-out was not projected exactly once';end if;
  select occurred_at into first_end from public.attendance_events where worker_session_id=session_id and event_type='SESSION_END';
  update public.worker_sessions set ended_at='2026-03-01T04:45:00Z' where id=session_id;
  perform public.project_worker_session_attendance_v1(session_id);
  if (select count(*) from public.attendance_events where worker_session_id=session_id)<>2 or
     (select occurred_at from public.attendance_events where worker_session_id=session_id and event_type='SESSION_END')<>first_end then
    raise exception 'Replayed sync rewrote immutable clock event';end if;
  insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,started_at,ended_at)
  values(unlinked_session,shop,day_id,unlinked_worker,'2026-02-28T20:00:00Z','2026-02-28T22:00:00Z');
  if exists(select 1 from public.attendance_events where worker_session_id=unlinked_session) then
    raise exception 'Unlinked historical worker must not be assigned to an employee by inference';end if;
  result:=public.set_employee_compensation_v2(owner,employee,shop,'PER_SHIFT',25000,'2026-02-01',31,'payroll-config-1');
  if not coalesce((result->>'ok')::boolean,false) then raise exception 'Compensation failed: %',result;end if;
  first_compensation:=(result->>'compensationId')::uuid;
  result:=public.set_employee_compensation_v2(owner,employee,shop,'PER_SHIFT',25000,'2026-02-01',31,'payroll-config-1');
  if not coalesce((result->>'replayed')::boolean,false) or (result->>'compensationId')::uuid<>first_compensation then raise exception 'Compensation not idempotent';end if;
  result:=public.set_employee_compensation_v2(owner,employee,shop,'HOURLY',6000,'2026-02-01',25,'payroll-config-2');
  if not coalesce((result->>'ok')::boolean,false) or (result->>'version')::integer<>2 then raise exception 'Same-date rate revision must retain history: %',result;end if;
  if (select count(*) from public.employee_compensation where employee_id=employee)<>2 or (select payday_of_month from public.employee_compensation where id=first_compensation)<>31 then
    raise exception 'Previous compensation record was mutated';end if;
  result:=public.set_employee_compensation_v2(owner,employee,shop,'HOURLY',6000,'2026-03-01',32,'payroll-invalid');
  if coalesce((result->>'ok')::boolean,false) then raise exception 'Invalid payday accepted';end if;
  result:=public.set_employee_compensation_v2(employee,employee,shop,'HOURLY',6000,'2026-03-01',25,'payroll-forbidden');
  if coalesce((result->>'ok')::boolean,false) then raise exception 'Worker changed own rate';end if;
  insert into public.finance_accounts(id,business_id,shop_id,account_type,name,active,opening_balance_minor)
  values(account,b,shop,'CASH','Payroll Cash',true,0);
  result:=public.record_staff_payment_v1(owner,employee,shop,'2026-02-01','2026-02-28',25000,25000,account,'2026-02-28',null,null,'actual-payment-1');
  if not coalesce((result->>'ok')::boolean,false) then raise exception 'Actual pay failed: %',result;end if;
  payment_id:=(result->>'staffPaymentRecordId')::uuid;
  movement_id:=(result->>'financeMovementId')::uuid;
  result:=public.record_staff_payment_v1(owner,employee,shop,'2026-02-01','2026-02-28',25000,25000,account,'2026-02-28',null,null,'actual-payment-1');
  if not coalesce((result->>'replayed')::boolean,false) or (result->>'staffPaymentRecordId')::uuid<>payment_id then raise exception 'Payment replay was not idempotent';end if;
  result:=public.record_staff_payment_v1(owner,employee,shop,'2026-02-01','2026-02-28',25000,26000,account,'2026-02-28',null,null,'actual-payment-1');
  if coalesce((result->>'ok')::boolean,false) then raise exception 'Conflicting payment replay accepted';end if;
  if (select count(*) from public.staff_payment_records where business_id=b)<>1 or
     (select count(*) from public.staff_payment_expense_events where business_id=b)<>1 or
     (select count(*) from public.finance_movements where business_id=b and movement_type='STAFF_PAYMENT')<>1 or
     (select amount_minor from public.finance_movements where id=movement_id)<>-25000 then
    raise exception 'Actual salary did not post exactly once to expense event and Finance';end if;
  if exists(select 1 from public.expenses where shop_id=shop) then raise exception 'Salary must not create another manual expense';end if;
end $$;
