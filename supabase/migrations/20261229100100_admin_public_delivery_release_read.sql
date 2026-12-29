-- Owner-only read of the audited release version used by the Admin toggle.
create function public.read_admin_public_delivery_release_v1(p_employee_id uuid,p_shop_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
begin
 if not exists(select 1 from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'delivery.manage') a where a.authorized and a.employee_role='OWNER') then
  raise exception 'TUX_ADMIN_DELIVERY_PERMISSION_REQUIRED';
 end if;
 return coalesce((select jsonb_build_object('enabled',r.enabled,'version',r.version) from private.public_delivery_release r where r.shop_id=p_shop_id),jsonb_build_object('enabled',false,'version',0));
end $$;
revoke all on function public.read_admin_public_delivery_release_v1(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_admin_public_delivery_release_v1(uuid,uuid) to service_role;
