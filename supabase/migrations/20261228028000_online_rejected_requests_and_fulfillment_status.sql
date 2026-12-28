begin;
create index tux_online_rejected_requests_recent on public.online_order_requests(shop_id,resolved_at desc,id) where status='REJECTED';
create function public.list_tux_rejected_online_order_requests_v1(p_auth_user_id uuid,p_device_id uuid,p_limit integer default 100) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare s uuid;
begin
 s:=private.tux_operations_device_shop_v1(p_auth_user_id,p_device_id);
 if s is null then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'TUX_ONLINE_ORDER_LIMIT_INVALID';end if;
 return (select coalesce(jsonb_agg(value order by resolved_at desc,id),'[]'::jsonb) from (
 select r.id,r.resolved_at,jsonb_build_object('requestId',r.id,'shopId',r.shop_id,'onlineOrderNumber',case when t.order_number is null then null else 'ON-'||t.order_number::text end,'fulfillmentPreference',r.fulfillment_preference,'customerName',r.customer_name,'normalizedPhone',r.normalized_phone,'resolvedAt',to_char(r.resolved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'customerRejectionReason',r.customer_rejection_reason) value
 from public.online_order_requests r left join private.tux_online_order_public_tracking t on t.request_id=r.id where r.shop_id=s and r.status='REJECTED' order by r.resolved_at desc,r.id limit p_limit) rows);
end $$;
revoke all on function public.list_tux_rejected_online_order_requests_v1(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.list_tux_rejected_online_order_requests_v1(uuid,uuid,integer) to service_role;
create or replace function private.read_tux_online_order_public_status_v1(p_request_id uuid) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('schemaVersion',1,'orderNumber','ON-'||t.order_number::text,
 'status',case when r.status='REJECTED' then 'REJECTED' when r.status in ('PENDING','PROCESSING') then 'SUBMITTED'
 when o.status='DONE' then case when r.fulfillment_preference='DELIVERY' then 'DELIVERED' else 'COLLECTED' end
 when o.status='RETURNED' then case when r.fulfillment_preference='DELIVERY' then 'RETURNED' else 'CANCELLED' end
 when o.status='CANCELLED' then 'CANCELLED'
 when r.fulfillment_preference='DELIVERY' and o.status='ACTIVE' and o.dispatched_at is not null then 'OUT_FOR_DELIVERY'
 when r.fulfillment_preference='PICKUP' and o.status='ACTIVE' and nullif(o.snapshot_json #>> '{lifecycle,readyForPickupAt}','') is not null then 'READY_FOR_PICKUP' else 'PREPARING' end,
 'updatedAt',greatest(r.updated_at,coalesce(o.updated_at,r.updated_at))) || case when r.fulfillment_preference='DELIVERY' then jsonb_build_object('fulfillmentPreference','DELIVERY') else '{}'::jsonb end || case when r.status='REJECTED' and r.customer_rejection_reason is not null then jsonb_build_object('rejectionReason',r.customer_rejection_reason) else '{}'::jsonb end
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id left join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id where t.request_id=p_request_id
$$;
revoke all on function private.read_tux_online_order_public_status_v1(uuid) from public,anon,authenticated,service_role;
commit;
