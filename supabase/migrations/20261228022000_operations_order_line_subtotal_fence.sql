-- Defense in depth for the canonical materializer: an accepted placement
-- must agree with its own immutable item/modifier facts, not today's catalog.
begin;
create function private.assert_tux_placement_line_subtotal_v1()
returns trigger language plpgsql security definer set search_path=''
as $$
declare
  v_order_id uuid;
  v_subtotal bigint;
  v_line_subtotal numeric;
  v_line_count bigint;
begin
  v_order_id := (new.envelope_json #>> '{payload,order,id}')::uuid;
  select o.items_subtotal_minor into v_subtotal from public.orders o
    where o.shop_id=new.shop_id and o.id=v_order_id;
  if not found then
    raise exception 'TUX_SYNC_ORDER_LINE_SUBTOTAL_MISMATCH';
  end if;
  select count(*), coalesce(sum((i.unit_price_minor::numeric + coalesce((
      select sum(m.unit_price_minor::numeric*m.quantity)
      from public.order_item_modifiers m
      where m.shop_id=i.shop_id and m.order_item_id=i.id
    ),0))*i.quantity),0)
    into v_line_count,v_line_subtotal
    from public.order_items i where i.shop_id=new.shop_id and i.order_id=v_order_id;
  if v_line_count=0 or v_line_subtotal is distinct from v_subtotal::numeric then
    raise exception 'TUX_SYNC_ORDER_LINE_SUBTOTAL_MISMATCH';
  end if;
  return new;
end;
$$;
revoke all on function private.assert_tux_placement_line_subtotal_v1() from public,anon,authenticated,service_role;
-- Receipts are finalized only after all order/item/modifier/payment mutations
-- in the same transaction. Failure rolls back all rows and receipt counter.
create trigger tux_order_line_subtotal_fence
before insert on public.operations_sync_event_receipts
for each row when (new.event_type='ORDER_PLACED')
execute function private.assert_tux_placement_line_subtotal_v1();
commit;
