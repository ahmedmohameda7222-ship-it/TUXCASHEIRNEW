-- Production had default broad anon/authenticated grants on the foundational
-- tables, although RLS denies all direct writes. RLS does not protect TRUNCATE.
-- Preserve the actual public catalog RPCs, device SELECT policies and trusted
-- service-role access. Fail closed if policy ownership changed unexpectedly.
do $$
declare name text;
begin
  foreach name in array array['audit_events','business_days','combo_beverage_options','customer_contacts','delivery_zones','expenses','inventory_items','inventory_movements','menu_categories','modifiers','online_order_requests','operations_sync_event_receipts','order_item_combo_beverages','order_item_modifiers','order_items','order_status_events','order_types','orders','payment_methods','payments','product_modifiers','products','recipe_lines','reconciliation_lines','reconciliations','worker_sessions','workers'] loop
    if exists(select 1 from pg_policy p where p.polrelid=to_regclass('public.'||name)) then raise exception 'Unexpected client policy on service-owned table %',name; end if;
  end loop;
  foreach name in array array['devices','operations_configuration_snapshots','shop_memberships','shops','worker_menu_layouts','worker_ui_preferences'] loop
    if not exists(select 1 from pg_policies p where p.schemaname='public' and p.tablename=name and p.cmd='SELECT' and 'authenticated'=any(p.roles))
      or exists(select 1 from pg_policies p where p.schemaname='public' and p.tablename=name and p.cmd<>'SELECT') then raise exception 'Unexpected client policy shape on %',name; end if;
  end loop;
end $$;
revoke all privileges on table
  public.audit_events, public.business_days, public.combo_beverage_options,
  public.customer_contacts, public.delivery_zones, public.expenses,
  public.inventory_items, public.inventory_movements, public.menu_categories,
  public.modifiers, public.online_order_requests, public.operations_sync_event_receipts,
  public.order_item_combo_beverages, public.order_item_modifiers, public.order_items,
  public.order_status_events, public.order_types, public.orders, public.payment_methods,
  public.payments, public.product_modifiers, public.products, public.recipe_lines,
  public.reconciliation_lines, public.reconciliations, public.worker_sessions, public.workers
  from public, anon, authenticated;
revoke all privileges on table public.devices, public.operations_configuration_snapshots,
  public.shop_memberships, public.shops, public.worker_menu_layouts, public.worker_ui_preferences
  from public, anon, authenticated;
grant select on table public.devices, public.operations_configuration_snapshots,
  public.shop_memberships, public.shops, public.worker_menu_layouts, public.worker_ui_preferences
  to authenticated;
