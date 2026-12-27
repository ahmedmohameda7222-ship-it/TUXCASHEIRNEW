-- A physical count remains postable without a cost estimate. Freeze canonical
-- valuation at count creation, including unknown, not the old default zero.
-- Historical saved counts/movements remain untouched.
alter table public.stocktake_lines alter column unit_cost_minor drop not null;
alter table public.stocktake_lines alter column unit_cost_minor drop default;
create function private.bind_stocktake_canonical_cost_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 select c.weighted_unit_cost_minor into new.unit_cost_minor
 from public.stocktakes s join public.inventory_cost_state c on c.shop_id=s.shop_id
 where s.id=new.stocktake_id and c.inventory_item_id=new.inventory_item_id;
 return new;
end $$;
revoke all on function private.bind_stocktake_canonical_cost_v1() from public,anon,authenticated,service_role;
create trigger stocktake_canonical_cost before insert on public.stocktake_lines for each row execute function private.bind_stocktake_canonical_cost_v1();
