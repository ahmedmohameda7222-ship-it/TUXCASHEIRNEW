begin;
-- Service-only bounded projection; Admin BFF must check owner business/shop scope first.
create function public.read_tux_admin_online_order_numbers_v1(p_shop_id uuid,p_request_ids uuid[],p_order_ids uuid[],p_order_number text default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
begin
 if p_shop_id is null or coalesce(cardinality(p_request_ids),0)+coalesce(cardinality(p_order_ids),0)>200 or (p_order_number is not null and p_order_number !~ '^ON-[1-9][0-9]{0,18}$') then raise exception 'TUX_ADMIN_ONLINE_REFERENCE_INVALID';end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('requestId',r.id,'acceptedOrderId',r.accepted_order_id,'onlineOrderNumber','ON-'||t.order_number::text,'customerRejectionReason',r.customer_rejection_reason) order by r.created_at desc,r.id),'[]'::jsonb) from public.online_order_requests r join private.tux_online_order_public_tracking t on t.request_id=r.id where r.shop_id=p_shop_id and (r.id=any(coalesce(p_request_ids,'{}'::uuid[])) or r.accepted_order_id=any(coalesce(p_order_ids,'{}'::uuid[])) or (p_order_number is not null and 'ON-'||t.order_number::text=p_order_number)));
end $$;
revoke all on function public.read_tux_admin_online_order_numbers_v1(uuid,uuid[],uuid[],text) from public,anon,authenticated;
grant execute on function public.read_tux_admin_online_order_numbers_v1(uuid,uuid[],uuid[],text) to service_role;
commit;
