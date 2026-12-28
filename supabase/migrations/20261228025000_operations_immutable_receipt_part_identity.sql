-- Accepted immutable item/payment parts must never be reassigned or
-- overwritten during another checkout. Receipt replay returns before mutation.
begin;
create function private.preserve_tux_order_item_fact_v1()
returns trigger language plpgsql set search_path=''
as $$
begin
  if new is distinct from old then
    raise exception 'TUX_SYNC_ORDER_ITEM_FACT_IMMUTABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.preserve_tux_order_item_fact_v1() from public,anon,authenticated,service_role;
create trigger tux_order_item_fact_immutable before update on public.order_items
for each row execute function private.preserve_tux_order_item_fact_v1();

create function private.preserve_tux_order_payment_fact_v1()
returns trigger language plpgsql set search_path=''
as $$
begin
  if new is distinct from old then
    raise exception 'TUX_SYNC_ORDER_PAYMENT_FACT_IMMUTABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.preserve_tux_order_payment_fact_v1() from public,anon,authenticated,service_role;
create trigger tux_order_payment_fact_immutable before update on public.payments
for each row execute function private.preserve_tux_order_payment_fact_v1();

-- A newly accepted placement must have its exact immutable row sum, count and
-- identities. Missing event-time account mapping remains a deliberate gap;
-- when a SALE exists, its amount may not disagree with the actual tender fact.
create function private.assert_tux_placement_payment_allocation_v1()
returns trigger language plpgsql security definer set search_path=''
as $$
declare
  v_order_id uuid;
  v_total bigint;
  v_sum numeric;
  v_count bigint;
  v_payment_snapshot jsonb;
  v_item_snapshot jsonb;
begin
  v_order_id:=(new.envelope_json#>>'{payload,order,id}')::uuid;
  select total_minor into v_total from public.orders where shop_id=new.shop_id and id=v_order_id;
  if not found then raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH'; end if;
  select count(*),coalesce(sum(p.allocated_minor::numeric),0) into v_count,v_sum
    from public.payments p where p.shop_id=new.shop_id and p.order_id=v_order_id;
  if v_sum is distinct from v_total::numeric then raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH';end if;
  v_payment_snapshot:=new.envelope_json#>'{payload,order,payments}';
  if jsonb_typeof(v_payment_snapshot)='array' and (
      jsonb_array_length(v_payment_snapshot)<>v_count or
      (select count(distinct value->>'id') from jsonb_array_elements(v_payment_snapshot))<>v_count or
      exists(select 1 from jsonb_array_elements(v_payment_snapshot) x(value)
       where not exists(select 1 from public.payments p where p.shop_id=new.shop_id and p.order_id=v_order_id and p.id::text=x.value->>'id'))
    ) then raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH';end if;
  v_item_snapshot:=new.envelope_json#>'{payload,order,items}';
  -- Older internal fixture/import envelopes may not carry item IDs; live
  -- V1 client snapshots always do. Validate identity when supplied.
  if jsonb_typeof(v_item_snapshot)='array' and not exists(
       select 1 from jsonb_array_elements(v_item_snapshot) x(value) where x.value->>'id' is null)
      and ((select count(*) from public.order_items i where i.shop_id=new.shop_id and i.order_id=v_order_id)<>jsonb_array_length(v_item_snapshot)
       or (select count(distinct value->>'id') from jsonb_array_elements(v_item_snapshot))<>jsonb_array_length(v_item_snapshot)
       or exists(select 1 from jsonb_array_elements(v_item_snapshot) x(value)
           where not exists(select 1 from public.order_items i where i.shop_id=new.shop_id and i.order_id=v_order_id and i.id::text=x.value->>'id'))) then
    raise exception 'TUX_SYNC_ORDER_ITEM_IDENTITY_MISMATCH';
  end if;
  if exists(select 1 from public.payments p join public.finance_movements f
      on f.source_id=p.id::text and f.source_kind='PAYMENT' and f.source_effect='SALE'
      where p.shop_id=new.shop_id and p.order_id=v_order_id and f.amount_minor is distinct from p.allocated_minor) then
    raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH';
  end if;
  return new;
end;
$$;
revoke all on function private.assert_tux_placement_payment_allocation_v1() from public,anon,authenticated,service_role;
create trigger tux_order_payment_allocation_fence before insert on public.operations_sync_event_receipts
for each row when (new.event_type='ORDER_PLACED')
execute function private.assert_tux_placement_payment_allocation_v1();
commit;
