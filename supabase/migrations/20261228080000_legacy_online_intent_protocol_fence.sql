-- An Operations client that cannot represent immutable customer payment intent
-- must not see, claim, release or reject a modern request using a legacy RPC.
-- Keep old pending orders/retries unchanged; the modern protocol remains exact.
begin;

create function private.list_tux_online_order_requests_authority_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_limit integer,
  p_include_modern boolean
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
      and (p_include_modern is true or request.requested_total_minor is null)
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

revoke all on function private.list_tux_online_order_requests_authority_v1(uuid,uuid,integer,boolean)
  from public,anon,authenticated,service_role;

create or replace function public.list_tux_online_order_requests_v1(p_auth_user_id uuid,p_device_id uuid,p_limit integer default 100)
returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select private.list_tux_online_order_requests_authority_v1(p_auth_user_id,p_device_id,p_limit,false)
$$;
revoke all on function public.list_tux_online_order_requests_v1(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.list_tux_online_order_requests_v1(uuid,uuid,integer) to service_role;

-- Keep reference-only clients on the legacy subset, before the limit applies.
create or replace function public.list_tux_online_order_requests_v2(p_auth_user_id uuid,p_device_id uuid,p_limit integer default 100)
returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select coalesce(jsonb_agg(private.add_tux_online_order_reference_v1(value) order by ordinality),'[]'::jsonb)
 from jsonb_array_elements(private.list_tux_online_order_requests_authority_v1(p_auth_user_id,p_device_id,p_limit,false)) with ordinality
$$;
revoke all on function public.list_tux_online_order_requests_v2(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.list_tux_online_order_requests_v2(uuid,uuid,integer) to service_role;

create or replace function public.list_tux_online_order_requests_v3(p_auth_user_id uuid,p_device_id uuid,p_limit integer default 100)
returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select coalesce(jsonb_agg(private.add_tux_online_order_intent_v1(private.add_tux_online_order_reference_v1(value)) order by ordinality),'[]'::jsonb)
 from jsonb_array_elements(private.list_tux_online_order_requests_authority_v1(p_auth_user_id,p_device_id,p_limit,true)) with ordinality
$$;
revoke all on function public.list_tux_online_order_requests_v3(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.list_tux_online_order_requests_v3(uuid,uuid,integer) to service_role;

-- Authorize the exact device/shop BEFORE exposing whether a request is modern.
-- Hold the request row lock through the canonical operation; no check/claim gap.
create function private.assert_tux_legacy_online_order_request_v1(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_shop uuid; v_modern boolean;
begin
 v_shop:=private.tux_operations_device_shop_v1(p_auth_user_id,p_device_id);
 if v_shop is null then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 select (requested_total_minor is not null or payment_allocations is not null) into v_modern
 from public.online_order_requests where id=p_request_id and shop_id=v_shop for update;
 if not found then raise exception 'TUX_ONLINE_ORDER_NOT_FOUND';end if;
 if v_modern then raise exception 'TUX_ONLINE_ORDER_CLIENT_UPGRADE_REQUIRED';end if;
end $$;
revoke all on function private.assert_tux_legacy_online_order_request_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Move the existing canonical implementations without copying or changing claim,
-- lease, reservation, identity, release and rejection business rules.
alter function public.claim_tux_online_order_request_v1(uuid,uuid,uuid) set schema private;
alter function private.claim_tux_online_order_request_v1(uuid,uuid,uuid) rename to claim_tux_online_order_request_authority_v1;
revoke all on function private.claim_tux_online_order_request_authority_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
alter function public.reject_tux_online_order_request_v1(uuid,uuid,uuid,uuid,text) set schema private;
alter function private.reject_tux_online_order_request_v1(uuid,uuid,uuid,uuid,text) rename to reject_tux_online_order_request_authority_v1;
revoke all on function private.reject_tux_online_order_request_authority_v1(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
alter function public.release_tux_online_order_request_claim_v1(uuid,uuid,uuid,uuid) set schema private;
alter function private.release_tux_online_order_request_claim_v1(uuid,uuid,uuid,uuid) rename to release_tux_online_order_request_claim_authority_v1;
revoke all on function private.release_tux_online_order_request_claim_authority_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.claim_tux_online_order_request_v1(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 perform private.assert_tux_legacy_online_order_request_v1(p_auth_user_id,p_device_id,p_request_id);
 return private.claim_tux_online_order_request_authority_v1(p_auth_user_id,p_device_id,p_request_id);
end $$;
revoke all on function public.claim_tux_online_order_request_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_tux_online_order_request_v1(uuid,uuid,uuid) to service_role;
create or replace function public.claim_tux_online_order_request_v2(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 return private.add_tux_online_order_reference_v1(public.claim_tux_online_order_request_v1(p_auth_user_id,p_device_id,p_request_id));
end $$;
revoke all on function public.claim_tux_online_order_request_v2(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_tux_online_order_request_v2(uuid,uuid,uuid) to service_role;
create or replace function public.claim_tux_online_order_request_v3(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select private.add_tux_online_order_intent_v1(private.add_tux_online_order_reference_v1(private.claim_tux_online_order_request_authority_v1(p_auth_user_id,p_device_id,p_request_id)))
$$;
revoke all on function public.claim_tux_online_order_request_v3(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_tux_online_order_request_v3(uuid,uuid,uuid) to service_role;

create function public.reject_tux_online_order_request_v1(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid,p_processing_order_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 perform private.assert_tux_legacy_online_order_request_v1(p_auth_user_id,p_device_id,p_request_id);
 return private.reject_tux_online_order_request_authority_v1(p_auth_user_id,p_device_id,p_request_id,p_processing_order_id,p_reason);
end $$;
revoke all on function public.reject_tux_online_order_request_v1(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reject_tux_online_order_request_v1(uuid,uuid,uuid,uuid,text) to service_role;
create or replace function public.reject_tux_online_order_request_v2(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid,p_processing_order_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare result jsonb; reason text:=btrim(coalesce(p_reason,''));
begin
 if length(reason) not between 1 and 240 or reason ~ '[[:cntrl:]<>]' then raise exception 'TUX_ONLINE_ORDER_REJECTION_REASON_INVALID';end if;
 result:=private.reject_tux_online_order_request_authority_v1(p_auth_user_id,p_device_id,p_request_id,p_processing_order_id,reason);
 update public.online_order_requests set customer_rejection_reason=reason where id=p_request_id and status='REJECTED' and rejection_reason=reason and customer_rejection_reason is null;
 return result;
end $$;
revoke all on function public.reject_tux_online_order_request_v2(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reject_tux_online_order_request_v2(uuid,uuid,uuid,uuid,text) to service_role;

create function public.release_tux_online_order_request_claim_v1(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid,p_processing_order_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 perform private.assert_tux_legacy_online_order_request_v1(p_auth_user_id,p_device_id,p_request_id);
 return private.release_tux_online_order_request_claim_authority_v1(p_auth_user_id,p_device_id,p_request_id,p_processing_order_id);
end $$;
revoke all on function public.release_tux_online_order_request_claim_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.release_tux_online_order_request_claim_v1(uuid,uuid,uuid,uuid) to service_role;
create function public.release_tux_online_order_request_claim_v2(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid,p_processing_order_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select private.release_tux_online_order_request_claim_authority_v1(p_auth_user_id,p_device_id,p_request_id,p_processing_order_id)
$$;
revoke all on function public.release_tux_online_order_request_claim_v2(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.release_tux_online_order_request_claim_v2(uuid,uuid,uuid,uuid) to service_role;
commit;
