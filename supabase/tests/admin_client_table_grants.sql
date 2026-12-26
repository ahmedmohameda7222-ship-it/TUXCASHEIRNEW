-- Verify the intended service-only tables and six device-readable tables.
do $$
declare name text; role_name text; privilege_name text;
begin
  foreach name in array array['audit_events','business_days','combo_beverage_options','customer_contacts','delivery_zones','expenses','inventory_items','inventory_movements','menu_categories','modifiers','online_order_requests','operations_sync_event_receipts','order_item_combo_beverages','order_item_modifiers','order_items','order_status_events','order_types','orders','payment_methods','payments','product_modifiers','products','recipe_lines','reconciliation_lines','reconciliations','worker_sessions','workers'] loop
    foreach role_name in array array['anon','authenticated'] loop
      foreach privilege_name in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
        if has_table_privilege(role_name,'public.'||name,privilege_name) then raise exception 'unnecessary client grant % % %',role_name,name,privilege_name; end if;
      end loop;
    end loop;
  end loop;
  foreach name in array array['devices','operations_configuration_snapshots','shop_memberships','shops','worker_menu_layouts','worker_ui_preferences'] loop
    if not has_table_privilege('authenticated','public.'||name,'SELECT') then raise exception 'device SELECT missing %',name; end if;
    foreach privilege_name in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege('anon','public.'||name,privilege_name) or has_table_privilege('authenticated','public.'||name,privilege_name) then raise exception 'unsafe client write grant % %',name,privilege_name; end if;
    end loop;
    if has_table_privilege('anon','public.'||name,'SELECT') then raise exception 'anonymous select grant %',name; end if;
  end loop;
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and (has_table_privilege('anon',c.oid,'truncate,references,trigger') or has_table_privilege('authenticated',c.oid,'truncate,references,trigger'))) then raise exception 'client DDL-like table grant remains'; end if;
  if not has_function_privilege('anon','public.read_catalog_public_v1(uuid)','execute') or not has_function_privilege('anon','public.read_catalog_public_ordering_v2(uuid)','execute') then raise exception 'public menu reads broken'; end if;
  if not has_function_privilege('authenticated','public.put_worker_menu_layout_v2(uuid,uuid,jsonb,text,jsonb,bigint)','execute') then raise exception 'device scoped layout RPC broken'; end if;
  raise notice 'PASS client table privilege boundary; public catalog and scoped device RPC preserved';
end $$;
