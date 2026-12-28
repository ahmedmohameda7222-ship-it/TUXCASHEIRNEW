-- The restaurant's service day rolls at 06:00 Cairo wall time independent
-- of elapsed time since opening. Delayed offline events retain original time.
begin;
create or replace function private.business_day_requires_recovery_v1(p_started timestamptz, p_event_at timestamptz)
returns boolean language sql stable strict set search_path=pg_catalog as $$
 select p_event_at < p_started or
   ((p_event_at at time zone 'Africa/Cairo') - interval '6 hours')::date >
   ((p_started at time zone 'Africa/Cairo') - interval '6 hours')::date
$$;
revoke all on function private.business_day_requires_recovery_v1(timestamptz,timestamptz) from public,anon,authenticated;
commit;
