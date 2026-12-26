-- An identity sequence is allocated before commit. Reading it as a high-water
-- mark can permanently omit a lower sequence from an in-flight transaction.
-- Publish only already committed feed rows, assigning the delivery cursor when
-- the authorized reader first observes them. No writer takes this reader lock.
alter table public.inventory_movement_feed
  add column delivered_sequence bigint;
-- Existing acknowledged cursor values remain valid; no historical rewrites.
update public.inventory_movement_feed set delivered_sequence=sequence;
-- Delivery cursors are allocated by multiple reader connections; do not cache
-- blocks of values that could later be issued out of order.
alter sequence public.inventory_movement_feed_sequence_seq cache 1;
create unique index inventory_movement_feed_delivery_idx
  on public.inventory_movement_feed(shop_id,delivered_sequence)
  where delivered_sequence is not null;
create index inventory_movement_feed_pending_idx
  on public.inventory_movement_feed(shop_id,sequence)
  where delivered_sequence is null;

create or replace function public.read_operations_inventory_feed_page_v1(
  p_shop_id uuid,p_cursor bigint,p_limit integer
) returns table(sequence bigint,movement_id uuid)
language plpgsql security definer
set search_path=pg_catalog,public as $$
declare
  v_source_sequence bigint;
begin
  if p_shop_id is null or p_cursor is null or p_cursor<0
    or p_limit is null or p_limit not between 1 and 251 then
    raise exception 'TUX_INVENTORY_FEED_INVALID_PAGE' using errcode='22023';
  end if;
  -- Same-shop readers serialize only delivery cursor assignment. Cross-shop
  -- readers and all inventory writers remain independent.
  perform pg_advisory_xact_lock(hashtextextended('tux-inventory-feed-reader:'||p_shop_id::text,0));
  -- Avoid needless assignment during replay/catch-up of already published pages.
  if (select count(*) from (
        select 1 from public.inventory_movement_feed f
        where f.shop_id=p_shop_id and f.delivered_sequence>p_cursor
        limit p_limit
      ) existing_page)<p_limit then
    for v_source_sequence in
      select f.sequence from public.inventory_movement_feed f
      where f.shop_id=p_shop_id and f.delivered_sequence is null
      order by f.sequence limit p_limit
    loop
      -- Source allocation order preserves dependency order within a commit.
      -- Late commits receive a new larger delivery cursor, never an old one.
      update public.inventory_movement_feed f
      set delivered_sequence=nextval('public.inventory_movement_feed_sequence_seq'::regclass)
      where f.sequence=v_source_sequence and f.shop_id=p_shop_id and f.delivered_sequence is null;
    end loop;
  end if;
  return query select f.delivered_sequence,f.movement_id
    from public.inventory_movement_feed f
    where f.shop_id=p_shop_id and f.delivered_sequence>p_cursor
    order by f.delivered_sequence limit p_limit;
end;
$$;
revoke all on function public.read_operations_inventory_feed_page_v1(uuid,bigint,integer)
  from public,anon,authenticated;
grant execute on function public.read_operations_inventory_feed_page_v1(uuid,bigint,integer)
  to service_role;
