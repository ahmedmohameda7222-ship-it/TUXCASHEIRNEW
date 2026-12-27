-- Disposable, fully migrated PostgreSQL only. No live database.
insert into public.shops(id,name,active) values('32000000-0000-4000-8000-000000000998','Bulk race QA',true);
insert into public.workers(id,shop_id,display_name,pin_hash,active) values('33000000-0000-4000-8000-000000000998','32000000-0000-4000-8000-000000000998','QA cashier','qa-only-fake',true);
insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values('34000000-0000-4000-8000-000000000998','32000000-0000-4000-8000-000000000998','OPEN',now(),'33000000-0000-4000-8000-000000000998');
insert into public.businesses(id,name) values('31000000-0000-4000-8000-000000000998','Bulk race QA');
insert into public.business_shops(business_id,shop_id) values('31000000-0000-4000-8000-000000000998','32000000-0000-4000-8000-000000000998');
insert into public.business_employees(id,business_id,display_name,role,active) values('37000000-0000-4000-8000-000000000998','31000000-0000-4000-8000-000000000998','QA owner','OWNER',true);
insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values('31000000-0000-4000-8000-000000000998','37000000-0000-4000-8000-000000000998','32000000-0000-4000-8000-000000000998');
select public.manage_inventory_definition_v1('37000000-0000-4000-8000-000000000998','32000000-0000-4000-8000-000000000998','item.create',null,null,'{"name":"Race Bag","unitLabel":"bag","trackingMode":"BULK_MANUAL"}'::jsonb,'bulk-race-create');
insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,worker_id,idempotency_key,source_kind,created_at)
select gen_random_uuid(),shop_id,'34000000-0000-4000-8000-000000000998',id,'BULK_STOCK_RECEIVED',1000000,0,'33000000-0000-4000-8000-000000000998','qa-bulk-race-opening','OPERATIONS',now() from public.inventory_items where shop_id='32000000-0000-4000-8000-000000000998' and name='Race Bag';
