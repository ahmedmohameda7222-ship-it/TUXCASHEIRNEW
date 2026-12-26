-- Disposable PostgreSQL fixture; does not modify production or persist test data.
begin;
do $$
declare
  b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); r jsonb;
begin
  insert into public.businesses(id,name) values(b,'Date QA');
  insert into public.shops(id,name,active) values(s,'Date QA',true);
  insert into public.business_shops(business_id,shop_id) values(b,s);
  insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'QA owner','OWNER',true);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
  -- Submitted a microsecond before midnight in Cairo and rejected just after it.
  insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,status,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor,rejection_reason,created_at,updated_at,resolved_at)
  values(gen_random_uuid(),s,gen_random_uuid(),repeat('a',64),repeat('b',64),'REJECTED','PICKUP','CASH','QA fixture','[{"productName":"Fixture","quantity":1}]',0,'Test rejection','2026-12-24T21:59:59.999999Z','2026-12-24T22:00:00.000001Z','2026-12-24T22:00:00.000001Z');
  r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],date '2026-12-24',date '2026-12-24');
  if r->>'failedOnlineOrderCount' is distinct from '0' then raise exception 'submission day incorrectly reports rejection: %',r; end if;
  r:=public.admin_plan7_dashboard_metrics_v1(e,array[s],date '2026-12-25',date '2026-12-25');
  if r->>'failedOnlineOrderCount' is distinct from '1' then raise exception 'rejection day omits rejection: %',r; end if;
  raise notice 'PASS dashboard rejected online count uses resolution day across Cairo midnight';
end $$;
rollback;
