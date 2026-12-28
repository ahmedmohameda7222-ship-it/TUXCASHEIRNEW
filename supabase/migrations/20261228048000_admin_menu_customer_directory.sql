-- Dedicated single-restaurant account directory. Menu profiles are global to this
-- dedicated installation; never return them if active restaurant scope is ambiguous.
create function private.menu_customer_directory_scope_v1(p_employee_id uuid,p_shop_id uuid)
returns boolean language sql stable security definer set search_path=pg_catalog,public,private as $$
 select exists(select 1 from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'customers.view') a
 join public.business_employees e on e.id=p_employee_id and e.business_id=a.business_id
 join public.shops s on s.id=p_shop_id
 where a.authorized and e.active and e.role='OWNER' and s.active and s.lifecycle_state='ACTIVE')
 and (select count(*) from public.shops s where s.active and s.lifecycle_state='ACTIVE')=1
$$;
revoke all on function private.menu_customer_directory_scope_v1(uuid,uuid) from public,anon,authenticated,service_role;

create function public.admin_menu_customer_accounts_v1(p_employee_id uuid,p_shop_id uuid,p_query text,p_offset integer,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare result jsonb;
begin
 if not private.menu_customer_directory_scope_v1(p_employee_id,p_shop_id) then raise exception 'TUX_ADMIN_CUSTOMER_PERMISSION_REQUIRED' using errcode='42501';end if;
 if p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 50 then raise exception 'invalid account directory page' using errcode='22023';end if;
 with eligible as materialized (
 select p.user_id,p.name,p.contact_number from public.menu_customer_profiles p join auth.users u on u.id=p.user_id
 where u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
 ), filtered as materialized (
 select * from eligible where strpos(lower(name||' '||contact_number),lower(left(trim(coalesce(p_query,'')),80)))>0
 ), page as (
 select * from filtered order by lower(name),user_id offset p_offset limit p_limit
 ) select jsonb_build_object('total',(select count(*) from eligible),'matching',(select count(*) from filtered),'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',user_id,'name',name,'contactNumber',contact_number) order by lower(name),user_id) from page),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.admin_menu_customer_accounts_v1(uuid,uuid,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_menu_customer_accounts_v1(uuid,uuid,text,integer,integer) to service_role;

create function public.admin_menu_customer_account_v1(p_employee_id uuid,p_shop_id uuid,p_account_id uuid,p_offset integer,p_limit integer)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare result jsonb; can_orders boolean;
begin
 if not private.menu_customer_directory_scope_v1(p_employee_id,p_shop_id) then raise exception 'TUX_ADMIN_CUSTOMER_PERMISSION_REQUIRED' using errcode='42501';end if;
 if p_offset is null or p_offset<0 or p_limit is null or p_limit not between 1 and 50 then raise exception 'invalid account history page' using errcode='22023';end if;
 select exists(select 1 from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'orders.view') a where a.authorized) into can_orders;
 select jsonb_build_object('id',p.user_id,'name',p.name,'contactNumber',p.contact_number,
 'addresses',coalesce((select jsonb_agg(jsonb_build_object('id',ad.id,'address',ad.address,'buildingNumber',ad.building_number,'apartmentNumber',ad.apartment_number,'landmark',ad.landmark) order by ad.created_at desc,ad.id) from public.menu_customer_saved_addresses ad where ad.auth_user_id=p.user_id),'[]'::jsonb),
 'orderCount',case when can_orders then (select count(*) from public.online_order_requests r where r.customer_auth_user_id=p.user_id and r.shop_id=p_shop_id) else null end,
 'orders',case when can_orders then coalesce((select jsonb_agg(item order by created_at desc,id desc) from (
 select r.created_at,r.id,jsonb_build_object('id',r.id,'orderId',r.accepted_order_id,'createdAt',r.created_at,'orderNumber',coalesce(private.read_tux_online_order_public_status_v1(r.id)->>'orderNumber','Unavailable'),'status',coalesce(private.read_tux_online_order_public_status_v1(r.id)->>'status',r.status),'totalMinor',o.total_minor) item
 from public.online_order_requests r left join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
 where r.customer_auth_user_id=p.user_id and r.shop_id=p_shop_id order by r.created_at desc,r.id desc offset p_offset limit p_limit
 ) history),'[]'::jsonb) else '[]'::jsonb end)
 into result from public.menu_customer_profiles p join auth.users u on u.id=p.user_id
 where p.user_id=p_account_id and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null;
 return result;
end $$;
revoke all on function public.admin_menu_customer_account_v1(uuid,uuid,uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_menu_customer_account_v1(uuid,uuid,uuid,integer,integer) to service_role;
