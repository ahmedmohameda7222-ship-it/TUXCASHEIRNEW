-- Customer reference is metadata separate from POS numbering. Existing RPCs stay
-- unchanged for older Operations builds; these wrappers reuse canonical auth and claims.
create function private.add_tux_online_order_reference_v1(p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare n text;
begin
 select 'ON-'||t.order_number::text into n from private.tux_online_order_public_tracking t
 join public.online_order_requests r on r.id=t.request_id where r.id=(p_request->>'requestId')::uuid and r.shop_id=(p_request->>'shopId')::uuid;
 if n is null then raise exception 'TUX_ONLINE_ORDER_REFERENCE_MISSING';end if;
 return p_request||jsonb_build_object('onlineOrderNumber',n);
end $$;
revoke all on function private.add_tux_online_order_reference_v1(jsonb) from public,anon,authenticated,service_role;
create function public.list_tux_online_order_requests_v2(p_auth_user_id uuid,p_device_id uuid,p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare payload jsonb;
begin
 payload:=public.list_tux_online_order_requests_v1(p_auth_user_id,p_device_id,p_limit);
 return (select coalesce(jsonb_agg(private.add_tux_online_order_reference_v1(value) order by ordinality),'[]'::jsonb) from jsonb_array_elements(payload) with ordinality);
end $$;
revoke all on function public.list_tux_online_order_requests_v2(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.list_tux_online_order_requests_v2(uuid,uuid,integer) to service_role;
create function public.claim_tux_online_order_request_v2(p_auth_user_id uuid,p_device_id uuid,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 return private.add_tux_online_order_reference_v1(public.claim_tux_online_order_request_v1(p_auth_user_id,p_device_id,p_request_id));
end $$;
revoke all on function public.claim_tux_online_order_request_v2(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_tux_online_order_request_v2(uuid,uuid,uuid) to service_role;

-- A client may not forge or change a customer reference. A canonical reservation
-- binds the request identity and the new POS order ID; old snapshots can omit it.
create function private.guard_tux_online_order_reference_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare n text:=new.snapshot_json->>'onlineOrderNumber'; expected text;
begin
 if tg_op='UPDATE' then
  if n is distinct from old.snapshot_json->>'onlineOrderNumber' then raise exception 'TUX_ONLINE_ORDER_REFERENCE_IMMUTABLE';end if;
  return new;
 end if;
 if n is null then return new;end if;
 select 'ON-'||t.order_number::text into expected from private.tux_online_order_public_tracking t
 join public.online_order_requests r on r.id=t.request_id
 join private.online_order_processing_reservations res on res.request_id=r.id and res.shop_id=r.shop_id
 where r.id::text=new.idempotency_key and r.shop_id=new.shop_id and res.processing_order_id=new.id;
 if new.source is distinct from 'ONLINE' or n is distinct from expected or expected is null then raise exception 'TUX_ONLINE_ORDER_REFERENCE_INVALID';end if;
 return new;
end $$;
revoke all on function private.guard_tux_online_order_reference_v1() from public,anon,authenticated,service_role;
create trigger tux_guard_online_order_reference before insert or update of snapshot_json on public.orders
for each row execute function private.guard_tux_online_order_reference_v1();
