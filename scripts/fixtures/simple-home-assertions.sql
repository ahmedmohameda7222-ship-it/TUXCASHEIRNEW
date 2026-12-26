-- Additional fixture for Home. Runs after the isolated Daily Close fixture.
create table public.workers(id uuid primary key, shop_id uuid, display_name text, active boolean);
create table public.worker_sessions(id uuid primary key,shop_id uuid,business_day_id uuid,worker_id uuid,started_at timestamptz,ended_at timestamptz);
create table public.online_order_requests(id uuid primary key,shop_id uuid,status text);
create or replace function public.resolve_admin_authorization_v1(p_employee_id uuid,p_shop_id uuid,p_permission text)
returns table(authorized boolean,business_id uuid) language sql as $$
select (p_employee_id='10000000-0000-4000-8000-000000000001' and p_shop_id='20000000-0000-4000-8000-000000000001') or (p_employee_id='10000000-0000-4000-8000-000000000002' and p_shop_id='20000000-0000-4000-8000-000000000001' and p_permission='reports.view'),'30000000-0000-4000-8000-000000000001'::uuid $$;
create function private.inventory_stock_alert_counts_v1(uuid[]) returns table(low_stock_count bigint,out_of_stock_count bigint) language sql as $$ select 2::bigint,1::bigint $$;
insert into workers values ('90000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Hassan',true),('90000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','Other shop',true);
insert into worker_sessions values (gen_random_uuid(),'20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002','90000000-0000-4000-8000-000000000001','2026-12-26 22:01Z',null),(gen_random_uuid(),'20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000003','90000000-0000-4000-8000-000000000002','2026-12-26 22:01Z',null);
insert into online_order_requests values (gen_random_uuid(),'20000000-0000-4000-8000-000000000001','PENDING'),(gen_random_uuid(),'20000000-0000-4000-8000-000000000001','PROCESSING'),(gen_random_uuid(),'20000000-0000-4000-8000-000000000002','PENDING');
