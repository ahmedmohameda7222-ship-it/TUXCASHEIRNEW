-- Simplify workforce to actual Operations attendance and versioned hourly/per-shift rates.
-- Historical compensation, attendance originals, reports and Finance movements are retained.
alter table public.employee_compensation
  add column payday_of_month integer;
alter table public.employee_compensation
  drop constraint employee_compensation_compensation_type_check;
alter table public.employee_compensation
  add constraint employee_compensation_compensation_type_check
    check (compensation_type in ('HOURLY','PER_SHIFT','MONTHLY')),
  add constraint employee_compensation_payday_check
    check ((payday_of_month is null or payday_of_month between 1 and 31)
      and (compensation_type <> 'PER_SHIFT' or payday_of_month is not null));
-- A corrected same-date rate is an additional immutable version, not a row rewrite.
alter table public.employee_compensation
  drop constraint employee_compensation_employee_effective_uq;

create or replace function public.set_employee_compensation_v2(
  p_actor_employee_id uuid,
  p_employee_id uuid,
  p_shop_id uuid,
  p_compensation_type text,
  p_rate_minor bigint,
  p_effective_from date,
  p_payday_of_month integer,
  p_command_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_employee public.business_employees%rowtype;
  v_denial text;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_version bigint;
  v_id uuid;
begin
  if p_compensation_type not in ('HOURLY','PER_SHIFT')
     or p_payday_of_month is null or p_payday_of_month not between 1 and 31 or p_rate_minor is null or p_rate_minor < 0
     or p_effective_from is null or p_shop_id is null or nullif(btrim(p_command_id), '') is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_compensation');
  end if;
  select * into v_employee from public.business_employees where id = p_employee_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'employee_not_found'); end if;

  v_denial := private.workforce_global_target_denial_v1(p_actor_employee_id, p_employee_id, 'staff.manage');
  if v_denial is not null then return jsonb_build_object('ok', false, 'code', v_denial); end if;
  if not exists (
    select 1 from public.employee_shop_assignments
    where business_id = v_employee.business_id and employee_id = p_employee_id and shop_id = p_shop_id
  ) then return jsonb_build_object('ok', false, 'code', 'employee_shop_assignment_required'); end if;

  v_fingerprint := private.workforce_fingerprint_v1(jsonb_build_object(
    'employeeId', p_employee_id, 'compensationType', p_compensation_type,
    'rateMinor', p_rate_minor, 'effectiveFrom', p_effective_from,
    'paydayOfMonth', p_payday_of_month, 'shopId', p_shop_id
  ));
  perform pg_advisory_xact_lock(hashtextextended(v_employee.business_id::text || ':workforce:' || p_command_id, 0));
  v_replay := private.workforce_command_replay_v1(v_employee.business_id, p_command_id, 'SET_EMPLOYEE_COMPENSATION', v_fingerprint);
  if v_replay is not null then return v_replay; end if;

  select coalesce(max(version), 0) + 1 into v_version
  from public.employee_compensation where employee_id = p_employee_id;
  insert into public.employee_compensation(
    business_id, employee_id, compensation_type, rate_minor, effective_from,
    version, created_by_employee_id, payday_of_month
  ) values (
    v_employee.business_id, p_employee_id, p_compensation_type, p_rate_minor,
    p_effective_from, v_version, p_actor_employee_id, p_payday_of_month
  ) returning id into v_id;

  v_result := jsonb_build_object('ok', true, 'replayed', false, 'compensationId', v_id, 'version', v_version);
  perform private.store_workforce_command_receipt_v1(v_employee.business_id, p_command_id, 'SET_EMPLOYEE_COMPENSATION', v_fingerprint, v_result);
  perform public.append_admin_audit_event_v1(
    v_employee.business_id, p_shop_id, p_actor_employee_id, 'EMPLOYEE_COMPENSATION_CHANGED',
    'BUSINESS_EMPLOYEE', p_employee_id::text, null,
    jsonb_build_object('compensationType', p_compensation_type, 'rateMinor', p_rate_minor, 'effectiveFrom', p_effective_from, 'version', v_version, 'paydayOfMonth', p_payday_of_month),
    null, null, null, jsonb_build_object('source', 'workforce')
  );
  return v_result;
end;
$$;

revoke all on function public.set_employee_compensation_v2(uuid,uuid,uuid,text,bigint,date,integer,text)
  from public,anon,authenticated;
grant execute on function public.set_employee_compensation_v2(uuid,uuid,uuid,text,bigint,date,integer,text)
  to service_role;

-- Worker IDs have exactly one canonical employee link. Include a preserved inactive
-- link for historical sync/replays, rather than losing a session ending after suspension.
-- Never infer an employee from a display name or fabricate an end timestamp.
create or replace function public.project_worker_session_attendance_v1(p_worker_session_id uuid)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private as $$
declare
  v_session public.worker_sessions%rowtype;
  v_link public.employee_worker_links%rowtype;
begin
  if p_worker_session_id is null then
    return jsonb_build_object('ok',false,'code','worker_session_required');
  end if;
  select * into v_session from public.worker_sessions where id=p_worker_session_id;
  if not found then return jsonb_build_object('ok',false,'code','worker_session_not_found');end if;
  select * into v_link from public.employee_worker_links
    where worker_id=v_session.worker_id and shop_id=v_session.shop_id;
  if not found then return jsonb_build_object('ok',false,'code','employee_worker_link_missing');end if;
  insert into public.attendance_events(business_id,employee_id,shop_id,worker_id,worker_session_id,event_type,occurred_at)
  select v_link.business_id,v_link.employee_id,v_session.shop_id,v_session.worker_id,v_session.id,f.event_type,f.occurred_at
  from (values ('SESSION_START',v_session.started_at),('SESSION_END',v_session.ended_at)) f(event_type,occurred_at)
  where f.occurred_at is not null
  on conflict (worker_session_id,event_type) do nothing;
  return jsonb_build_object('ok',true,'workerSessionId',v_session.id,'employeeId',v_link.employee_id);
end $$;
revoke all on function public.project_worker_session_attendance_v1(uuid) from public,anon,authenticated;
grant execute on function public.project_worker_session_attendance_v1(uuid) to service_role;

create or replace function private.capture_worker_attendance_v1()
returns trigger language plpgsql security definer
set search_path = pg_catalog,public,private as $$
begin
  -- A heartbeat is not a new clock event. Trigger fires for canonical insert/end
  -- independently of the Operations sign-out, End Day, sync or lease-expiry entrypoint.
  perform public.project_worker_session_attendance_v1(new.id);
  return new;
end $$;
revoke all on function private.capture_worker_attendance_v1() from public,anon,authenticated,service_role;
create trigger worker_sessions_capture_attendance_v1
  after insert or update of started_at,ended_at on public.worker_sessions
  for each row execute function private.capture_worker_attendance_v1();

-- If an existing legacy worker is deliberately linked to a canonical employee later,
-- project that exact worker ID's real historical sessions (not a name-based match).
create or replace function private.capture_linked_worker_attendance_v1()
returns trigger language plpgsql security definer
set search_path = pg_catalog,public,private as $$
begin
  insert into public.attendance_events(business_id,employee_id,shop_id,worker_id,worker_session_id,event_type,occurred_at)
  select new.business_id,new.employee_id,ws.shop_id,ws.worker_id,ws.id,f.event_type,f.occurred_at
  from public.worker_sessions ws
  cross join lateral (values('SESSION_START',ws.started_at),('SESSION_END',ws.ended_at)) f(event_type,occurred_at)
  where ws.shop_id=new.shop_id and ws.worker_id=new.worker_id and f.occurred_at is not null
  on conflict (worker_session_id,event_type) do nothing;
  return new;
end $$;
revoke all on function private.capture_linked_worker_attendance_v1() from public,anon,authenticated,service_role;
create trigger employee_worker_link_capture_attendance_v1
  after insert on public.employee_worker_links
  for each row execute function private.capture_linked_worker_attendance_v1();

-- Backfill only canonical worker IDs already linked to an employee, preserving
-- existing event identity/corrections and all Ops historical timestamps.
insert into public.attendance_events(business_id,employee_id,shop_id,worker_id,worker_session_id,event_type,occurred_at)
select l.business_id,l.employee_id,ws.shop_id,ws.worker_id,ws.id,f.event_type,f.occurred_at
from public.worker_sessions ws
join public.employee_worker_links l on l.shop_id=ws.shop_id and l.worker_id=ws.worker_id
cross join lateral (values('SESSION_START',ws.started_at),('SESSION_END',ws.ended_at)) f(event_type,occurred_at)
where f.occurred_at is not null
on conflict (worker_session_id,event_type) do nothing;

create index if not exists worker_sessions_shop_worker_time_idx
  on public.worker_sessions(shop_id,worker_id,started_at);
create index if not exists staff_payment_records_shop_history_idx
  on public.staff_payment_records(business_id,shop_id,created_at desc,id desc);
