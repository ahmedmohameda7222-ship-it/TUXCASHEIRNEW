-- One authoritative, uncached snapshot for each authenticated Admin request.
-- Service-role transport eliminates repeated network round-trips; there is no
-- new public authentication route, no token material returned, and no cache.
create or replace function public.load_tux_admin_session_context_v1(p_token_hash text)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
 'session',jsonb_build_object('id',s.id,'business_id',s.business_id,'employee_id',s.employee_id,
   'csrf_token_hash',s.csrf_token_hash,'expires_at',s.expires_at,'revoked_at',s.revoked_at,
   'reauthenticated_at',s.reauthenticated_at,'credential_version',s.credential_version),
 'employee',case when e.id is null then null else jsonb_build_object('id',e.id,'business_id',e.business_id,
   'display_name',e.display_name,'role',e.role,'pin_hash',case when e.active and e.role='OWNER' and s.revoked_at is null and s.expires_at>now() and s.credential_version=e.credential_version then e.pin_hash else null end,'active',e.active,'credential_version',e.credential_version) end,
 'scope',case when e.active and e.role='OWNER' and s.revoked_at is null and s.expires_at>now() and s.credential_version=e.credential_version then
   coalesce((select jsonb_agg(jsonb_build_object('shop_id',sh.id,'name',sh.name,'active',sh.active,
     'lifecycle_state',sh.lifecycle_state,'temporary_closed',sh.temporary_closed) order by sh.id)
     from public.business_shops bs join public.shops sh on sh.id=bs.shop_id
     where bs.business_id=e.business_id and sh.active and sh.lifecycle_state='ACTIVE'),'[]'::jsonb)
   else '[]'::jsonb end
 ) from public.admin_sessions s left join public.business_employees e on e.id=s.employee_id and e.business_id=s.business_id
 where s.token_hash=p_token_hash and p_token_hash ~ '^[0-9a-f]{64}$';
$$;
revoke all on function public.load_tux_admin_session_context_v1(text) from public,anon,authenticated;
grant execute on function public.load_tux_admin_session_context_v1(text) to service_role;
