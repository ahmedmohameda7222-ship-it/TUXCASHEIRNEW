-- Only for an isolated, fully migrated disposable database.
insert into public.shops(id,name,active) values('32000000-0000-4000-8000-000000000999','Inventory concurrency QA',true);
insert into public.workers(id,shop_id,display_name,pin_hash,active)
values('33000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999','QA cashier','qa-only-fake',true);
insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id)
values('34000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999','OPEN',now(),'33000000-0000-4000-8000-000000000999');
insert into public.order_types(id,shop_id,name,behavior,sort_order)
values('35000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999','Take away','TAKE_AWAY',0);
insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,
order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at)
select ('36000000-0000-4000-8000-00000000000'||i)::uuid,'32000000-0000-4000-8000-000000000999','34000000-0000-4000-8000-000000000999',i,
'qa-race-order-'||i,'POS','ACTIVE','33000000-0000-4000-8000-000000000999','QA cashier','35000000-0000-4000-8000-000000000999','Take away','TAKE_AWAY',10000,10000,now(),now() from generate_series(1,3) i;
insert into public.businesses(id,name) values('31000000-0000-4000-8000-000000000999','Inventory concurrency QA');
insert into public.business_shops(business_id,shop_id) values('31000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999');
insert into public.business_employees(id,business_id,display_name,role,active) values('37000000-0000-4000-8000-000000000999','31000000-0000-4000-8000-000000000999','QA owner','OWNER',true);
insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values('31000000-0000-4000-8000-000000000999','37000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999');
select public.manage_inventory_definition_v1('37000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999','item.create',null,null,
'{"name":"Race Sauce","unitLabel":"g","trackingMode":"RECIPE_TRACKED"}'::jsonb,'qa-race-create');
insert into public.admin_reason_codes(id,business_id,shop_id,reason_key,family,label,updated_by_employee_id)
values('38000000-0000-4000-8000-000000000999','31000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999','qa_race_count','STOCK_ADJUSTMENT','QA count','37000000-0000-4000-8000-000000000999');
select public.post_inventory_adjustment_v1('37000000-0000-4000-8000-000000000999','32000000-0000-4000-8000-000000000999',
(select id from public.inventory_items where shop_id='32000000-0000-4000-8000-000000000999' and name='Race Sauce'),1000000,'38000000-0000-4000-8000-000000000999',null,'qa-race-opening',false);
