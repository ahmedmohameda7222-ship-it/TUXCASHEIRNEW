-- Before the payroll migration, create old canonical sessions and one already
-- corrected immutable event in an isolated synthetic database.
do $$
declare
  b uuid := 'b1000000-0000-4000-8000-000000000001';
  shop uuid := 'b1000000-0000-4000-8000-000000000002';
  owner uuid := 'b1000000-0000-4000-8000-000000000003';
  employee uuid := 'b1000000-0000-4000-8000-000000000004';
  worker uuid := 'b1000000-0000-4000-8000-000000000005';
  day_id uuid := 'b1000000-0000-4000-8000-000000000006';
  closed_session uuid := 'b1000000-0000-4000-8000-000000000007';
  open_session uuid := 'b1000000-0000-4000-8000-000000000008';
  old_event uuid := 'b1000000-0000-4000-8000-000000000009';
  result jsonb;
begin
  insert into public.businesses(id,name) values(b,'Synthetic attendance backfill');
  insert into public.shops(id,name,active) values(shop,'Synthetic backfill shop',true);
  insert into public.business_shops(business_id,shop_id) values(b,shop);
  insert into public.business_employees(id,business_id,display_name,role,pin_lookup_hash,pin_hash,active)
  values (owner,b,'Historical owner','OWNER',repeat('4',64),'pbkdf2-sha256$210000$44444444444444444444444444444444$4444444444444444444444444444444444444444444444444444444444444444',true),
    (employee,b,'Historical employee','STAFF',repeat('5',64),'pbkdf2-sha256$210000$55555555555555555555555555555555$5555555555555555555555555555555555555555555555555555555555555555',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,employee,shop);
  insert into public.workers(id,shop_id,display_name,pin_hash,active,pin_lookup_hash)
  values(worker,shop,'Historical employee','pbkdf2-sha256$210000$55555555555555555555555555555555$5555555555555555555555555555555555555555555555555555555555555555',true,repeat('5',64));
  insert into public.employee_worker_links(business_id,employee_id,shop_id,worker_id,linked_by_employee_id,link_command_id)
  values(b,employee,shop,worker,owner,'backfill-fixture-link');
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no)
  values(day_id,shop,'OPEN','2026-02-26T18:00:00Z',worker,0);
  insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,started_at,ended_at)
  values(closed_session,shop,day_id,worker,'2026-02-26T19:00:00Z','2026-02-26T22:00:00Z'),
        (open_session,shop,day_id,worker,'2026-02-26T23:00:00Z',null);
  insert into public.attendance_events(id,business_id,employee_id,shop_id,worker_id,worker_session_id,event_type,occurred_at)
  values(old_event,b,employee,shop,worker,closed_session,'SESSION_START','2026-02-26T19:00:00Z');
  result:=public.correct_attendance_v1(owner,old_event,'2026-02-26T19:15:00Z','Synthetic historical correction','backfill-correction');
  if not coalesce((result->>'ok')::boolean,false) then raise exception 'Historical correction failed: %',result;end if;
end $$;
