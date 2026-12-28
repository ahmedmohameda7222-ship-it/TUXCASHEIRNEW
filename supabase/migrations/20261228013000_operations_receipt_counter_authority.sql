begin;
set local lock_timeout='5s';

-- The accepted relational receipt order is the canonical minimum allocation.
-- The Windows client advances its local counter on placement; the server must
-- do so atomically as part of the same accepted order transaction.
create function private.advance_tux_open_day_receipt_counter_v1()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if new.display_order_no > 9007199254740991
     and exists(select 1 from public.business_days d where d.id=new.business_day_id and d.shop_id=new.shop_id and d.status='OPEN') then
    raise exception 'TUX_RECEIPT_COUNTER_OVERFLOW';
  end if;
  update public.business_days d
  set last_allocated_display_order_no=new.display_order_no
  where d.id=new.business_day_id and d.shop_id=new.shop_id and d.status='OPEN'
    and d.last_allocated_display_order_no<new.display_order_no;
  return new;
end;
$$;
revoke all on function private.advance_tux_open_day_receipt_counter_v1() from public,anon,authenticated,service_role;

create trigger tux_open_day_receipt_counter
after insert or update of display_order_no on public.orders
for each row execute function private.advance_tux_open_day_receipt_counter_v1();

-- A delayed OPEN/close snapshot must not erase a number already allocated by
-- either the configured start or successfully accepted order. Never change a
-- previously CLOSED day's immutable historical counter in this function.
create function private.preserve_tux_open_day_receipt_counter_v1()
returns trigger language plpgsql set search_path=''
as $$
begin
  if old.status='OPEN' then
    if new.last_allocated_display_order_no<old.last_allocated_display_order_no then
      new.last_allocated_display_order_no:=old.last_allocated_display_order_no;
    end if;
    if new.last_allocated_display_order_no>9007199254740991 then
      raise exception 'TUX_RECEIPT_COUNTER_OVERFLOW';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.preserve_tux_open_day_receipt_counter_v1() from public,anon,authenticated,service_role;
create trigger tux_preserve_open_day_receipt_counter
before update of last_allocated_display_order_no on public.business_days
for each row execute function private.preserve_tux_open_day_receipt_counter_v1();

-- Backfill only currently OPEN days under the same advisory lock that
-- serializes order, financial writes and End Day. Never lower a counter.
do $backfill$
declare sid uuid;
begin
  for sid in select distinct d.shop_id from public.business_days d where d.status='OPEN' order by d.shop_id loop
    perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||sid::text,0));
    if exists(select 1 from public.orders o join public.business_days d on d.id=o.business_day_id and d.shop_id=o.shop_id
      where d.shop_id=sid and d.status='OPEN' and o.display_order_no>9007199254740991) then
      raise exception 'TUX_RECEIPT_COUNTER_OVERFLOW';
    end if;
    update public.business_days d
      set last_allocated_display_order_no=x.max_order
      from (select o.business_day_id,max(o.display_order_no) as max_order
            from public.orders o where o.shop_id=sid group by o.business_day_id) x
      where d.shop_id=sid and d.id=x.business_day_id and d.status='OPEN'
        and d.last_allocated_display_order_no<x.max_order;
  end loop;
end
$backfill$;
commit;
