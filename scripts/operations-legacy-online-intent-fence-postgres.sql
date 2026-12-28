begin;
do $test$
declare
  s uuid:=gen_random_uuid(); other_shop uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
  modern uuid:=gen_random_uuid(); legacy uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  k uuid:=gen_random_uuid(); legacy_order uuid; modern_order uuid; result jsonb;
  alloc jsonb:='[{"method":"CASH","amountMinor":40001},{"method":"INSTAPAY","amountMinor":53999}]';
begin
  insert into public.shops(id,name) values(s,'Legacy protocol QA'),(other_shop,'Foreign shop');
  insert into auth.users(id) values(a);
  insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values(gen_random_uuid(),s,a,'OPERATIONS_DEVICE',true);
  insert into public.devices(id,shop_id,label,auth_user_id,active) values(d,s,'QA Device',a,true);
  insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,requested_total_minor,payment_allocations,created_at)
   values(modern,s,k,repeat('a',64),repeat('b',64),'PICKUP','MIXED','QA Modern','01012345678','[{}]',94000,94000,alloc,now()-interval '2 minutes');
  insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor,created_at)
   values(legacy,s,gen_random_uuid(),repeat('c',64),repeat('b',64),'PICKUP','MIXED','QA Legacy','[{}]',94000,now()-interval '1 minute'),(outsider,other_shop,gen_random_uuid(),repeat('d',64),repeat('b',64),'PICKUP','CASH','QA Foreign','[{}]',94000,now());
  -- Old v1 and v2 windows can still find the legacy order even when modern
  -- orders precede it and the limit is 1. No stripping the intent to mimic legacy.
  result:=public.list_tux_online_order_requests_v1(a,d,1);
  if jsonb_array_length(result)<>1 or result#>>'{0,requestId}' is distinct from legacy::text then raise exception 'LEGACY_LIST_EXPOSED_MODERN'; end if;
  result:=public.list_tux_online_order_requests_v2(a,d,1);
  if jsonb_array_length(result)<>1 or result#>>'{0,requestId}' is distinct from legacy::text or result#>>'{0,onlineOrderNumber}' is null then raise exception 'LEGACY_REFERENCE_LIST_WRONG';end if;
  begin perform public.claim_tux_online_order_request_v1(a,d,modern);raise exception 'Legacy claim created a modern reservation';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_CLIENT_UPGRADE_REQUIRED' then raise;end if;end;
  begin perform public.claim_tux_online_order_request_v2(a,d,modern);raise exception 'Legacy reference claim created a modern reservation';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_CLIENT_UPGRADE_REQUIRED' then raise;end if;end;
  begin perform public.claim_tux_online_order_request_v1(a,d,outsider);raise exception 'Legacy claim read foreign order';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_NOT_FOUND' then raise;end if;end;
  begin perform public.claim_tux_online_order_request_v1(gen_random_uuid(),d,modern);raise exception 'Unauthorized claim read order intent';exception when raise_exception then if sqlerrm<>'TUX_DEVICE_NOT_AUTHORIZED' then raise;end if;end;
  if exists(select 1 from private.online_order_processing_reservations where request_id=modern) or (select status from public.online_order_requests where id=modern)<>'PENDING' then raise exception 'Legacy claim changed durable identity';end if;
  legacy_order:=(public.claim_tux_online_order_request_v2(a,d,legacy)->>'processingOrderId')::uuid;
  if (public.claim_tux_online_order_request_v1(a,d,legacy)->>'processingOrderId')::uuid is distinct from legacy_order then raise exception 'Legacy idempotent retry changed identity';end if;
  perform public.release_tux_online_order_request_claim_v1(a,d,legacy,legacy_order);
  legacy_order:=(public.claim_tux_online_order_request_v1(a,d,legacy)->>'processingOrderId')::uuid;
  perform public.reject_tux_online_order_request_v1(a,d,legacy,legacy_order,'Historical reason');
  if private.read_tux_online_order_public_status_v1(legacy) ? 'rejectionReason' then raise exception 'Legacy private rejection exposed';end if;
  result:=public.list_tux_online_order_requests_v3(a,d,1);
  if result#>>'{0,requestId}' is distinct from modern::text or result#>'{0,paymentAllocations}' is distinct from alloc then raise exception 'Modern exact intent unavailable';end if;
  modern_order:=(public.claim_tux_online_order_request_v3(a,d,modern)->>'processingOrderId')::uuid;
  begin perform public.reject_tux_online_order_request_v1(a,d,modern,modern_order,'Stale client');raise exception 'Legacy rejected modern';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_CLIENT_UPGRADE_REQUIRED' then raise;end if;end;
  begin perform public.release_tux_online_order_request_claim_v1(a,d,modern,modern_order);raise exception 'Legacy released modern';exception when raise_exception then if sqlerrm<>'TUX_ONLINE_ORDER_CLIENT_UPGRADE_REQUIRED' then raise;end if;end;
  if (public.claim_tux_online_order_request_v3(a,d,modern)->>'processingOrderId')::uuid is distinct from modern_order then raise exception 'Legacy operation changed modern reservation';end if;
  perform public.release_tux_online_order_request_claim_v2(a,d,modern,modern_order);
  if exists(select 1 from private.online_order_processing_reservations where request_id=modern) then raise exception 'Modern release did not clear reservation';end if;
  modern_order:=(public.claim_tux_online_order_request_v3(a,d,modern)->>'processingOrderId')::uuid;
  perform public.reject_tux_online_order_request_v2(a,d,modern,modern_order,'Sold out');
  perform public.reject_tux_online_order_request_v2(a,d,modern,modern_order,'Sold out');
  if private.read_tux_online_order_public_status_v1(modern)->>'rejectionReason' is distinct from 'Sold out' then raise exception 'Modern customer reason lost';end if;
  if exists(select 1 from public.orders where shop_id=s) or exists(select 1 from public.payments where shop_id=s) then raise exception 'Rejected requests created fake tender/order';end if;
  if has_function_privilege('anon','public.release_tux_online_order_request_claim_v2(uuid,uuid,uuid,uuid)','execute') or has_function_privilege('authenticated','public.release_tux_online_order_request_claim_v2(uuid,uuid,uuid,uuid)','execute') then raise exception 'Public release privilege';end if;
  if has_function_privilege('service_role','private.claim_tux_online_order_request_authority_v1(uuid,uuid,uuid)','execute') or has_function_privilege('service_role','private.list_tux_online_order_requests_authority_v1(uuid,uuid,integer,boolean)','execute') then raise exception 'Private authority callable directly';end if;
  raise notice 'PASS old v1/v2 list, claim, release/reject fences, legacy replay, modern reservation/intent, no invented payments, tenant and ACL';
end $test$;
rollback;
