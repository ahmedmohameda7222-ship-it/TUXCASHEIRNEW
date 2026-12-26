-- Scoped customer directory and exact order-history lookup; no data or policy changes.
create index if not exists customer_shop_links_business_shop_customer_idx
  on public.customer_shop_links (business_id, shop_id, canonical_customer_id);
create index if not exists orders_shop_customer_created_idx
  on public.orders (shop_id, customer_contact_id, created_at desc, id desc)
  where customer_contact_id is not null;
