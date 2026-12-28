begin;
-- One dedicated installation, with independent bounded workloads. The public
-- Edge is the trusted service-role admission boundary; no attacker-controlled
-- shop, customer, forwarding address, header or idempotency key is a budget ID.
create table private.menu_public_work_budget (
  kind text primary key check(kind in ('INTAKE','QUOTE')),
  window_started_at timestamptz not null,
  attempt_count integer not null check(attempt_count between 1 and 240)
);
alter table private.menu_public_work_budget enable row level security;
revoke all on private.menu_public_work_budget from public,anon,authenticated,service_role;
create function public.claim_tux_menu_public_work_budget_v1(p_kind text)
returns table(allowed boolean,retry_after_seconds integer)
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare
  v_now timestamptz:=clock_timestamp();
  v_start timestamptz;
  v_max integer;
begin
  if p_kind is null or p_kind not in ('INTAKE','QUOTE') then raise exception 'TUX_MENU_PUBLIC_WORK_KIND_INVALID' using errcode='22023';end if;
  v_max:=case when p_kind='INTAKE' then 240 else 120 end;
  insert into private.menu_public_work_budget as budget(kind,window_started_at,attempt_count)
  values(p_kind,v_now,1)
  on conflict(kind) do update set
    window_started_at=case when budget.window_started_at <= v_now-interval '60 seconds' then v_now else budget.window_started_at end,
    attempt_count=case when budget.window_started_at <= v_now-interval '60 seconds' then 1 else budget.attempt_count+1 end
  where budget.window_started_at <= v_now-interval '60 seconds' or budget.attempt_count<v_max
  returning window_started_at into v_start;
  if found then return query select true,0;
  else
    select budget.window_started_at into strict v_start from private.menu_public_work_budget budget where kind=p_kind;
    return query select false,least(60,greatest(1,ceil(extract(epoch from(v_start+interval '60 seconds'-clock_timestamp())))::integer));
  end if;
end $$;
revoke all on function public.claim_tux_menu_public_work_budget_v1(text) from public,anon,authenticated,service_role;
grant execute on function public.claim_tux_menu_public_work_budget_v1(text) to service_role;
commit;
