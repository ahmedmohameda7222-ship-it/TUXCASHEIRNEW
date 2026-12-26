-- Both Inventory and Purchasing create the same canonical ingredient.
-- Preserve the existing shop scope and historical rows. An existing collision
-- must be reconciled explicitly, never merged/deleted by a migration.
create unique index if not exists inventory_items_shop_normalized_name_uq
  on public.inventory_items (shop_id, lower(btrim(name)));
