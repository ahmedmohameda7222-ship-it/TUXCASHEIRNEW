begin;
-- Combine fulfillment/rejection projection with the frozen 024000 expiry boundary.
create or replace function private.read_tux_online_order_public_status_v1(p_request_id uuid) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('schemaVersion',1,'orderNumber','ON-'||t.order_number::text,
 'status',case when r.status='REJECTED' then 'REJECTED' when exp.unreviewed_expired then 'REJECTED' when r.status in ('PENDING','PROCESSING') then 'SUBMITTED'
 when o.status='DONE' then case when r.fulfillment_preference='DELIVERY' then 'DELIVERED' else 'COLLECTED' end
 when o.status='RETURNED' then case when r.fulfillment_preference='DELIVERY' then 'RETURNED' else 'CANCELLED' end
 when o.status='CANCELLED' then 'CANCELLED'
 when r.fulfillment_preference='DELIVERY' and o.status='ACTIVE' and o.dispatched_at is not null then 'OUT_FOR_DELIVERY'
 when r.fulfillment_preference='PICKUP' and o.status='ACTIVE' and nullif(o.snapshot_json #>> '{lifecycle,readyForPickupAt}','') is not null then 'READY_FOR_PICKUP' else 'PREPARING' end,
 'updatedAt',greatest(r.updated_at,coalesce(o.updated_at,r.updated_at),case when exp.unreviewed_expired then r.created_at+interval '6 hours' else r.updated_at end)) || case when r.fulfillment_preference='DELIVERY' then jsonb_build_object('fulfillmentPreference','DELIVERY') else '{}'::jsonb end || case when r.status='REJECTED' and r.customer_rejection_reason is not null then jsonb_build_object('rejectionReason',r.customer_rejection_reason) else '{}'::jsonb end
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id left join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id cross join lateral (select r.status='PENDING' and r.created_at<now()-interval '6 hours' and not exists(select 1 from private.online_order_processing_reservations res where res.request_id=r.id) as unreviewed_expired) exp
 where t.request_id=p_request_id
$$;
revoke all on function private.read_tux_online_order_public_status_v1(uuid) from public,anon,authenticated,service_role;
commit;
