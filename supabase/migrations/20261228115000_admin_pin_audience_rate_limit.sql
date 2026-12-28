begin;
-- One Admin authentication audience per dedicated TUX installation. A successful
-- login can clear its existing network bucket, never the independent audience
-- counter. A fixed window (not extended by denied claims) bounds recovery time.
create table private.admin_pin_audience_rate_limit (
  singleton boolean primary key default true check (singleton),
  window_started_at timestamptz not null,
  attempt_count integer not null check (attempt_count between 1 and 40)
);
alter table private.admin_pin_audience_rate_limit enable row level security;
revoke all on private.admin_pin_audience_rate_limit from public,anon,authenticated,service_role;

-- Preserve the existing service-only RPC signature so login, own credential
-- rotation, reauth and older Admin BFF deployments cannot bypass the audience
-- fence. Authorize the network first: a single network can consume at most 8 of
-- the 40 audience slots unless a legitimate successful login clears its bucket.
create or replace function public.claim_tux_admin_pin_attempt(
  p_rate_key text,
  p_max_attempts integer default 8,
  p_window_seconds integer default 900
)
returns table(allowed boolean, retry_after_seconds integer)
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare
  v_now timestamptz := clock_timestamp();
  v_start timestamptz;
  v_count integer;
  v_network_max integer;
  v_network_window integer;
begin
  if p_rate_key is null or p_rate_key !~ '^[0-9a-f]{64}$' then
    raise exception 'TUX_ADMIN_PIN_RATE_KEY_INVALID';
  end if;
  if p_max_attempts is null or p_max_attempts not between 1 and 100 then
    raise exception 'TUX_ADMIN_PIN_RATE_LIMIT_INVALID';
  end if;
  if p_window_seconds is null or p_window_seconds not between 60 and 86400 then
    raise exception 'TUX_ADMIN_PIN_RATE_WINDOW_INVALID';
  end if;
  v_network_max := least(p_max_attempts,8);
  v_network_window := greatest(p_window_seconds,900);
  insert into private.admin_pin_rate_limits as network(rate_key,window_started_at,attempt_count)
  values(p_rate_key,v_now,1)
  on conflict(rate_key) do update set
    window_started_at=case when network.window_started_at <= v_now-make_interval(secs=>v_network_window) then v_now else network.window_started_at end,
    attempt_count=case when network.window_started_at <= v_now-make_interval(secs=>v_network_window) then 1
      when network.attempt_count >= v_network_max then v_network_max+1 else network.attempt_count+1 end
  returning window_started_at,attempt_count into v_start,v_count;
  if v_count>v_network_max then
    return query select false,greatest(1,ceil(extract(epoch from (v_start+make_interval(secs=>v_network_window)-clock_timestamp())))::integer);
    return;
  end if;
  -- Atomic singleton upsert serializes concurrent distinct network claims.
  -- Rejected global claims do not increment the count or slide the window.
  v_now:=clock_timestamp();
  insert into private.admin_pin_audience_rate_limit as audience(singleton,window_started_at,attempt_count)
  values(true,v_now,1)
  on conflict(singleton) do update set
    window_started_at=case when audience.window_started_at <= v_now-interval '15 minutes' then v_now else audience.window_started_at end,
    attempt_count=case when audience.window_started_at <= v_now-interval '15 minutes' then 1 else audience.attempt_count+1 end
  where audience.window_started_at <= v_now-interval '15 minutes' or audience.attempt_count<40
  returning window_started_at into v_start;
  if found then
    return query select true,0;
  else
    select audience.window_started_at into strict v_start from private.admin_pin_audience_rate_limit audience where singleton;
    return query select false,greatest(1,ceil(extract(epoch from(v_start+interval '15 minutes'-clock_timestamp())))::integer);
  end if;
end $$;
revoke all on function public.claim_tux_admin_pin_attempt(text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.claim_tux_admin_pin_attempt(text,integer,integer) to service_role;
commit;
