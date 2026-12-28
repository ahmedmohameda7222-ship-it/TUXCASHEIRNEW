-- Retain the existing six-hour unreviewed intake policy on all boundaries,
-- not merely on the next anonymous order insertion. No accepted, processing,
-- or durably reserved order expires here; nothing is deleted.
create function private.expire_tux_unreviewed_online_requests_v1(p_shop uuid,p_request uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 update public.online_order_requests request
 set status='REJECTED',rejection_reason='INTAKE_EXPIRED_UNREVIEWED',resolved_at=now(),updated_at=now()
 where request.shop_id=p_shop and (p_request is null or request.id=p_request)
 and request.status='PENDING' and request.created_at < now()-interval '6 hours'
 and not exists (
  select 1 from private.online_order_processing_reservations reservation
  where reservation.request_id=request.id
 );
end $$;
revoke all on function private.expire_tux_unreviewed_online_requests_v1(uuid,uuid) from public,anon,authenticated,service_role;

-- v2 list/claim wrappers call these canonical v1 functions, as do older
-- clients. Preserve existing authentication, response fields and reservations.
create or replace function public.list_tux_online_order_requests_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $list_online_orders_with_rewards$
declare
  v_shop_id uuid;
  v_result jsonb;
begin
  v_shop_id := private.tux_operations_device_shop_v1(p_auth_user_id, p_device_id);
  if v_shop_id is null then
    raise exception 'TUX_DEVICE_NOT_AUTHORIZED';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'TUX_ONLINE_ORDER_LIMIT_INVALID';
  end if;

  update public.online_order_requests request
  set status = 'PENDING',
      processing_device_id = null,
      processing_order_id = null,
      processing_started_at = null,
      processing_expires_at = null,
      updated_at = now()
  where request.shop_id = v_shop_id
    and request.status = 'PROCESSING'
    and request.processing_expires_at <= now();

  perform private.expire_tux_unreviewed_online_requests_v1(v_shop_id, null);

  select coalesce(jsonb_agg(row_payload order by created_at, request_id), '[]'::jsonb)
  into v_result
  from (
    select
      request.id as request_id,
      request.created_at,
      jsonb_build_object(
        'requestId', request.id,
        'shopId', request.shop_id,
        'status', request.status,
        'catalogRevision', request.catalog_revision,
        'fulfillmentPreference', request.fulfillment_preference,
        'paymentPreference', request.payment_preference,
        'customerName', request.customer_name,
        'normalizedPhone', request.normalized_phone,
        'deliveryAddress', request.delivery_address,
        'requestedShopId', coalesce(request.requested_shop_id, request.shop_id),
        'deliveryZoneId', request.delivery_zone_id,
        'deliveryZoneName', request.delivery_zone_name,
        'deliveryFeeMinor', request.delivery_fee_minor,
        'deliveryMinimumOrderMinor', request.delivery_minimum_order_minor,
        'deliveryFallbackUsed', request.delivery_fallback_used,
        'trustedItems', request.trusted_items,
        'itemsSubtotalMinor', request.items_subtotal_minor,
        'orderNote', request.order_note,
        'promotionId', request.promotion_id,
        'loyaltyPointsToRedeem', request.loyalty_points_to_redeem,
        'createdAt', request.created_at,
        'processingOrderId', request.processing_order_id,
        'processingStartedAt', request.processing_started_at,
        'processingExpiresAt', request.processing_expires_at,
        'processingDeviceId', request.processing_device_id,
        'reservationOriginDeviceId', reservation.origin_device_id
      ) as row_payload
    from public.online_order_requests request
    left join private.online_order_processing_reservations reservation
      on reservation.request_id = request.id
     and reservation.shop_id = request.shop_id
    where request.shop_id = v_shop_id
      and (
        request.status = 'PENDING'
        or (
          request.status = 'PROCESSING'
          and request.processing_device_id = p_device_id
        )
      )
    order by request.created_at, request.id
    limit p_limit
  ) visible_requests;

  return v_result;
end;
$list_online_orders_with_rewards$;

revoke all on function public.list_tux_online_order_requests_v1(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.list_tux_online_order_requests_v1(uuid, uuid, integer)
  to service_role;

create or replace function public.claim_tux_online_order_request_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private, extensions
as $claim_online_order_with_rewards$
declare
  v_shop_id uuid;
  v_request public.online_order_requests%rowtype;
  v_processing_order_id uuid;
  v_reservation_origin_device_id uuid;
  v_origin_still_authorized boolean;
begin
  v_shop_id := private.tux_operations_device_shop_v1(p_auth_user_id, p_device_id);
  if v_shop_id is null then
    raise exception 'TUX_DEVICE_NOT_AUTHORIZED';
  end if;

  select * into v_request
  from public.online_order_requests request
  where request.id = p_request_id
    and request.shop_id = v_shop_id
  for update;

  if not found then
    raise exception 'TUX_ONLINE_ORDER_NOT_FOUND';
  end if;

  if v_request.status = 'PROCESSING'
     and v_request.processing_expires_at <= now() then
    update public.online_order_requests request
    set status = 'PENDING',
        processing_device_id = null,
        processing_order_id = null,
        processing_started_at = null,
        processing_expires_at = null,
        updated_at = now()
    where request.id = v_request.id
    returning * into v_request;
  end if;

  if v_request.status = 'PENDING' then
    select reservation.processing_order_id, reservation.origin_device_id
      into v_processing_order_id, v_reservation_origin_device_id
    from private.online_order_processing_reservations reservation
    where reservation.request_id = v_request.id
      and reservation.shop_id = v_shop_id
    for update;

    if v_processing_order_id is null then
      -- Claim already holds the request row lock. A timeout only applies before
      -- the first durable reservation; never expire an offline/reserved retry.
      -- Raising cannot persist an UPDATE in this transaction. List and token
      -- lookup persist canonical expiry; this guard prevents a direct stale claim.
      if v_request.created_at < now() - interval '6 hours' then
        raise exception 'TUX_ONLINE_ORDER_ALREADY_RESOLVED';
      end if;
      v_processing_order_id := extensions.gen_random_uuid();
      v_reservation_origin_device_id := p_device_id;
      insert into private.online_order_processing_reservations(
        request_id,
        processing_order_id,
        shop_id,
        origin_device_id,
        reserved_at
      ) values (
        v_request.id,
        v_processing_order_id,
        v_shop_id,
        p_device_id,
        now()
      );
    elsif v_reservation_origin_device_id is distinct from p_device_id then
      select exists (
        select 1
        from public.devices device
        join public.shop_memberships membership
          on membership.shop_id = device.shop_id
         and membership.auth_user_id = device.auth_user_id
        where device.id = v_reservation_origin_device_id
          and device.shop_id = v_shop_id
          and device.active
          and membership.role = 'OPERATIONS_DEVICE'
          and membership.active
      ) into v_origin_still_authorized;

      if v_origin_still_authorized then
        raise exception 'TUX_ONLINE_ORDER_RESERVATION_OWNED';
      end if;

      update private.online_order_processing_reservations reservation
      set origin_device_id = p_device_id
      where reservation.request_id = v_request.id
        and reservation.shop_id = v_shop_id
        and reservation.processing_order_id = v_processing_order_id
        and reservation.origin_device_id = v_reservation_origin_device_id
      returning reservation.origin_device_id into v_reservation_origin_device_id;

      if not found then
        raise exception 'TUX_ONLINE_ORDER_RESERVATION_TRANSFER_CONFLICT';
      end if;
    end if;

    update public.online_order_requests request
    set status = 'PROCESSING',
        processing_device_id = p_device_id,
        processing_order_id = v_processing_order_id,
        processing_started_at = now(),
        processing_expires_at = now() + interval '12 hours',
        updated_at = now()
    where request.id = v_request.id
    returning * into v_request;
  elsif v_request.status = 'PROCESSING' then
    if v_request.processing_device_id is distinct from p_device_id then
      raise exception 'TUX_ONLINE_ORDER_ALREADY_PROCESSING';
    end if;

    insert into private.online_order_processing_reservations(
      request_id,
      processing_order_id,
      shop_id,
      origin_device_id,
      reserved_at
    ) values (
      v_request.id,
      v_request.processing_order_id,
      v_shop_id,
      p_device_id,
      coalesce(v_request.processing_started_at, now())
    ) on conflict (request_id) do nothing;

    select reservation.origin_device_id
      into v_reservation_origin_device_id
    from private.online_order_processing_reservations reservation
    where reservation.request_id = v_request.id
      and reservation.shop_id = v_shop_id
      and reservation.processing_order_id = v_request.processing_order_id
    for update;
  else
    raise exception 'TUX_ONLINE_ORDER_ALREADY_RESOLVED';
  end if;

  if v_reservation_origin_device_id is null then
    raise exception 'TUX_ONLINE_ORDER_RESERVATION_MISSING';
  end if;

  return jsonb_build_object(
    'requestId', v_request.id,
    'shopId', v_request.shop_id,
    'status', v_request.status,
    'catalogRevision', v_request.catalog_revision,
    'fulfillmentPreference', v_request.fulfillment_preference,
    'paymentPreference', v_request.payment_preference,
    'customerName', v_request.customer_name,
    'normalizedPhone', v_request.normalized_phone,
    'deliveryAddress', v_request.delivery_address,
    'requestedShopId', coalesce(v_request.requested_shop_id, v_request.shop_id),
    'deliveryZoneId', v_request.delivery_zone_id,
    'deliveryZoneName', v_request.delivery_zone_name,
    'deliveryFeeMinor', v_request.delivery_fee_minor,
    'deliveryMinimumOrderMinor', v_request.delivery_minimum_order_minor,
    'deliveryFallbackUsed', v_request.delivery_fallback_used,
    'trustedItems', v_request.trusted_items,
    'itemsSubtotalMinor', v_request.items_subtotal_minor,
    'orderNote', v_request.order_note,
    'promotionId', v_request.promotion_id,
    'loyaltyPointsToRedeem', v_request.loyalty_points_to_redeem,
    'createdAt', v_request.created_at,
    'processingOrderId', v_request.processing_order_id,
    'processingStartedAt', v_request.processing_started_at,
    'processingExpiresAt', v_request.processing_expires_at,
    'processingDeviceId', v_request.processing_device_id,
    'reservationOriginDeviceId', v_reservation_origin_device_id
  );
end;
$claim_online_order_with_rewards$;

revoke all on function public.claim_tux_online_order_request_v1(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_tux_online_order_request_v1(uuid, uuid, uuid)
  to service_role;

-- Keep read-only account history projection consistent even before a write-capable boundary persists expiry.
create or replace function private.read_tux_online_order_public_status_v1(p_request_id uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('schemaVersion',1,'orderNumber','ON-'||t.order_number::text,
 'status',case when r.status='REJECTED' then 'REJECTED'
 when exp.unreviewed_expired then 'REJECTED'
 when r.status in ('PENDING','PROCESSING') then 'SUBMITTED'
 when o.status='DONE' then 'COLLECTED'
 when o.status in ('CANCELLED','RETURNED') then 'CANCELLED'
 when r.fulfillment_preference='PICKUP' and o.status='ACTIVE' and nullif(o.snapshot_json #>> '{lifecycle,readyForPickupAt}','') is not null then 'READY_FOR_PICKUP'
 else 'PREPARING' end,
 'updatedAt',greatest(r.updated_at,coalesce(o.updated_at,r.updated_at),
 case when exp.unreviewed_expired then r.created_at + interval '6 hours' else r.updated_at end))
 from private.tux_online_order_public_tracking t join public.online_order_requests r on r.id=t.request_id
 left join public.orders o on o.id=r.accepted_order_id and o.shop_id=r.shop_id
 cross join lateral (select r.status='PENDING' and r.created_at < now()-interval '6 hours'
   and not exists(select 1 from private.online_order_processing_reservations res where res.request_id=r.id)
   as unreviewed_expired) exp
 where t.request_id=p_request_id
$$;
revoke all on function private.read_tux_online_order_public_status_v1(uuid) from public,anon,authenticated,service_role;

-- Guest token lookup persists expiry after authorization by capability and rate limit.
create or replace function public.read_tux_online_order_tracking_v1(p_token text,p_source_fingerprint text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_now timestamptz:=clock_timestamp(); v_count integer; v_id uuid; v_shop uuid;
begin
 if p_token is null or p_token !~ '^[0-9a-f]{64}$' or p_source_fingerprint is null or p_source_fingerprint !~ '^[0-9a-f]{64}$' then return null;end if;
 insert into private.tux_online_order_tracking_rate(source_fingerprint,window_started_at,request_count)
 values(p_source_fingerprint,v_now,1)
 on conflict(source_fingerprint) do update set
  window_started_at=case when private.tux_online_order_tracking_rate.window_started_at <= v_now-interval '60 seconds' then v_now else private.tux_online_order_tracking_rate.window_started_at end,
  request_count=case when private.tux_online_order_tracking_rate.window_started_at <= v_now-interval '60 seconds' then 1 else private.tux_online_order_tracking_rate.request_count+1 end
 where private.tux_online_order_tracking_rate.window_started_at<=v_now-interval '60 seconds' or private.tux_online_order_tracking_rate.request_count<120
 returning request_count into v_count;
 if v_count is null then raise exception 'TUX_ONLINE_TRACKING_RATE_LIMITED';end if;
 -- Bounded housekeeping avoids a persistent history of gateway fingerprints.
 if random()<0.01 then
  delete from private.tux_online_order_tracking_rate where source_fingerprint in
  (select source_fingerprint from private.tux_online_order_tracking_rate where window_started_at<v_now-interval '1 day' limit 1000);
 end if;
 select t.request_id,r.shop_id into v_id,v_shop from private.tux_online_order_public_tracking t
 join public.online_order_requests r on r.id=t.request_id
 where t.token_digest=extensions.digest(p_token,'sha256');
 if not found then return null;end if;
 perform private.expire_tux_unreviewed_online_requests_v1(v_shop,v_id);
 return private.read_tux_online_order_public_status_v1(v_id);
end $$;
revoke all on function public.read_tux_online_order_tracking_v1(text,text) from public,anon,authenticated;
grant execute on function public.read_tux_online_order_tracking_v1(text,text) to service_role;
