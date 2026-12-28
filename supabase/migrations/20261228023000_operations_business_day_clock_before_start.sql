-- New activity cannot precede its own open day after a workstation clock
-- correction. Preserve ordinary overnight service and exact receipt retries.
begin;
create or replace function private.business_day_requires_recovery_v1(p_started timestamptz, p_event_at timestamptz)
returns boolean language sql stable strict set search_path=pg_catalog as $$
 select p_event_at < p_started or (p_event_at-p_started >= interval '12 hours' and (
   p_event_at-p_started >= interval '24 hours' or (
     (p_event_at at time zone 'Africa/Cairo')::date > (p_started at time zone 'Africa/Cairo')::date
     and (p_event_at at time zone 'Africa/Cairo')::time >= time '06:00'
   )
 ))
$$;
revoke all on function private.business_day_requires_recovery_v1(timestamptz,timestamptz) from public,anon,authenticated;
commit;
