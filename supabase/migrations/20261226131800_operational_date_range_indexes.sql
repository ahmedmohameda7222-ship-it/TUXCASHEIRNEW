-- Target measured operational queries, not every linter-suggested FK index.
-- Order/online history use immutable timestamp + id keysets; inventory period
-- queries use shop/date ordering. The rejected inbox is dated by resolution.
-- Existing unique and partial indexes are deliberately preserved.
create index if not exists orders_shop_created_id_idx
  on public.orders(shop_id, created_at desc, id desc);
create index if not exists online_order_requests_shop_created_id_idx
  on public.online_order_requests(shop_id, created_at desc, id desc);
create index if not exists online_order_requests_shop_rejected_resolved_idx
  on public.online_order_requests(shop_id, resolved_at)
  where status='REJECTED';
create index if not exists inventory_movements_shop_created_id_idx
  on public.inventory_movements(shop_id, created_at, id);
