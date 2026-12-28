-- Cross-device customer tracking: verified immutable account ownership,
-- no capability token or customer PII in the status response.
create function public.read_tux_menu_customer_order_tracking_v1(p_order_number text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_owner uuid:=auth.uid(); v_request uuid; v_number bigint;
begin
 if v_owner is null or not private.menu_customer_has_verified_email_v1()
 or not exists(select 1 from public.menu_customer_profiles where user_id=v_owner) then
  raise exception 'TUX_MENU_ACCOUNT_NOT_VERIFIED' using errcode='42501';end if;
 if p_order_number is null or p_order_number !~ '^ON-[1-9][0-9]{0,18}$'
 or substring(p_order_number from 4)::numeric>9223372036854775807 then return null;end if;
 v_number:=substring(p_order_number from 4)::bigint;
 begin
  select r.id into strict v_request from public.online_order_requests r
  join private.tux_online_order_public_tracking t on t.request_id=r.id
  where r.customer_auth_user_id=v_owner and t.order_number=v_number;
 exception when no_data_found or too_many_rows then return null;end;
 return private.read_tux_online_order_public_status_v1(v_request);
end $$;
revoke all on function public.read_tux_menu_customer_order_tracking_v1(text) from public,anon,authenticated,service_role;
grant execute on function public.read_tux_menu_customer_order_tracking_v1(text) to authenticated;
