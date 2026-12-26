-- Single grouped ledger scan replaces per-item lateral aggregate scans.
-- Keep the ledger authoritative, including archived/zero-movement items and
-- reserved quantity. No balance cache, trigger state or historical rewriting.
create or replace function public.read_admin_inventory_balances_v1(
  p_employee_id uuid,p_shop_id uuid
) returns table(
  inventory_item_id uuid,on_hand_micros bigint,reserved_micros bigint,available_micros bigint
) language plpgsql security definer
set search_path=pg_catalog,public,private as $$
begin
  perform 1 from private.admin_inventory_authority_v1(p_employee_id,p_shop_id,'inventory.view');
  return query
    select i.id,
      coalesce(sum(m.quantity_delta_micros),0)::bigint,
      coalesce(sum(m.reserved_delta_micros),0)::bigint,
      (coalesce(sum(m.quantity_delta_micros),0)-coalesce(sum(m.reserved_delta_micros),0))::bigint
    from public.inventory_items i
    left join public.inventory_movements m
      on m.shop_id=i.shop_id and m.inventory_item_id=i.id
    where i.shop_id=p_shop_id
    group by i.id order by i.id;
end;
$$;
revoke all on function public.read_admin_inventory_balances_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_admin_inventory_balances_v1(uuid,uuid) to service_role;
