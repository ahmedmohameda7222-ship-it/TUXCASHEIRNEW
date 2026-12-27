-- Manual stock capacity uses same shop/item lock as canonical ingest. Preserve historical ledger and Undo integrity.
create or replace function private.enforce_bulk_stock_capacity_v1()
returns trigger language plpgsql security definer set search_path = pg_catalog, public, private
as $bulk_stock_capacity$
declare v_available bigint;
begin
  if new.movement_type not in ('BULK_UNIT_FINISHED','BULK_STOCK_RECEIVED','UNDO_BULK_UNIT_FINISHED','UNDO_BULK_STOCK_RECEIVED') then return new; end if;
  if tg_argv[0] = 'lock' then
    perform pg_advisory_xact_lock(hashtextextended('tux-inventory:' || new.shop_id::text || ':' || new.inventory_item_id::text,0));
    return new;
  end if;
  if new.movement_type not in ('BULK_UNIT_FINISHED','UNDO_BULK_STOCK_RECEIVED') or new.quantity_delta_micros >= 0 then return new;end if;
  select b.available_micros into v_available from private.inventory_balance_v1(new.shop_id,new.inventory_item_id) b;
  if coalesce(v_available,0)<-(new.quantity_delta_micros::numeric) then raise exception 'TUX_BULK_STOCK_INSUFFICIENT';end if;
  return new;
end;
$bulk_stock_capacity$;
revoke all on function private.enforce_bulk_stock_capacity_v1() from public,anon,authenticated;
-- Lock before existing Undo trigger; check capacity after identity and claim validation.
create trigger inventory_movements_bulk_capacity_lock before insert on public.inventory_movements for each row execute function private.enforce_bulk_stock_capacity_v1('lock');
create trigger inventory_movements_bulk_undo_stock_capacity before insert on public.inventory_movements for each row execute function private.enforce_bulk_stock_capacity_v1('capacity');
