-- Isolated synthetic PostgreSQL fixture; never run against production.
create schema if not exists private;
do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$;
create table public.business_customers(id uuid primary key,business_id uuid not null,display_name text,normalized_phone text,merged_into_customer_id uuid);
create table public.customer_shop_links(business_id uuid,shop_id uuid,canonical_customer_id uuid,legacy_customer_contact_id uuid);
create table public.orders(id uuid primary key,shop_id uuid,customer_contact_id uuid,created_at timestamptz,total_minor bigint,status text,delivery_settlement_deferred boolean,done_at timestamptz);
create table public.payments(id uuid,order_id uuid,shop_id uuid,allocated_minor bigint);
create table public.admin_order_refunds(id uuid,business_id uuid,shop_id uuid,order_id uuid,amount_minor bigint,state text);
create function public.resolve_admin_authorization_v1(p_employee_id uuid,p_shop_id uuid,p_permission text) returns table(authorized boolean,business_id uuid,employee_role text,denial_code text) language sql as $$ select p_employee_id in ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002') and p_shop_id='20000000-0000-4000-8000-000000000001' and (p_permission='customers.view' or (p_permission='finance.view' and p_employee_id='10000000-0000-4000-8000-000000000001')), '30000000-0000-4000-8000-000000000001'::uuid,'OWNER'::text,null::text $$;
insert into business_customers values
('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Adam','+20101',null),
('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001','Zara','+20102',null),
('40000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000002','Foreign','+20103',null);
insert into customer_shop_links values
('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001'),
('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002'),
('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000003','50000000-0000-4000-8000-000000000003');
insert into orders values
('60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','2026-12-01',10000,'DONE',false,'2026-12-01'),
('60000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002','2026-12-02',20000,'DONE',false,'2026-12-02'),
('60000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002','2026-12-03',99999,'ACTIVE',true,null),
('60000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000003','2026-12-04',999999,'DONE',false,'2026-12-04');
insert into payments values
(gen_random_uuid(),'60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',10000),
(gen_random_uuid(),'60000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001',12000),
(gen_random_uuid(),'60000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001',8000),
(gen_random_uuid(),'60000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001',99999),
(gen_random_uuid(),'60000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000002',999999);
insert into admin_order_refunds values
(gen_random_uuid(),'30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002',2000,'POSTED'),
(gen_random_uuid(),'30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002',15000,'PENDING_APPROVAL');
