begin;
-- Separate the unauthenticated onboarding audience from enrolled-device PIN
-- authentication. A public bootstrap flood cannot deplete the enrolled worker
-- budget. The existing per-key RPC remains available to authenticated workers;
-- public device-bootstrap must call this new wrapper after HMAC/nonce validation.
create table private.worker_pin_bootstrap_audience_rate_limit (
  singleton boolean primary key default true check(singleton),
  window_started_at timestamptz not null,
  attempt_count integer not null check(attempt_count between 1 and 40)
);
alter table private.worker_pin_bootstrap_audience_rate_limit enable row level security;
revoke all on private.worker_pin_bootstrap_audience_rate_limit from public,anon,authenticated,service_role;

create function public.claim_tux_public_worker_pin_bootstrap_attempt_v1(
  p_rate_key text,p_max_attempts integer default 8,p_window_seconds integer default 900
)
returns table(allowed boolean,retry_after_seconds integer)
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare
  network record;
  v_now timestamptz;
  v_start timestamptz;
begin
  if p_max_attempts is distinct from 8 or p_window_seconds is distinct from 900 then
    raise exception 'TUX_WORKER_PUBLIC_PIN_POLICY_INVALID' using errcode='22023';
  end if;
  select * into strict network from public.claim_tux_worker_pin_bootstrap_attempt(p_rate_key,8,900);
  if network.allowed is not true then
    return query select false,network.retry_after_seconds;
    return;
  end if;
  v_now:=clock_timestamp();
  insert into private.worker_pin_bootstrap_audience_rate_limit as audience(singleton,window_started_at,attempt_count)
  values(true,v_now,1)
  on conflict(singleton) do update set
    window_started_at=case when audience.window_started_at <= v_now-interval '15 minutes' then v_now else audience.window_started_at end,
    attempt_count=case when audience.window_started_at <= v_now-interval '15 minutes' then 1 else audience.attempt_count+1 end
  where audience.window_started_at <= v_now-interval '15 minutes' or audience.attempt_count<40
  returning window_started_at into v_start;
  if found then
    return query select true,0;
  else
    select audience.window_started_at into strict v_start from private.worker_pin_bootstrap_audience_rate_limit audience where singleton;
    return query select false,greatest(1,ceil(extract(epoch from(v_start+interval '15 minutes'-clock_timestamp())))::integer);
  end if;
end $$;
revoke all on function public.claim_tux_public_worker_pin_bootstrap_attempt_v1(text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.claim_tux_public_worker_pin_bootstrap_attempt_v1(text,integer,integer) to service_role;
commit;
