-- Test-only pre-migration fixture runs in a rollback transaction.
create temp table online_scope_backfill_case(
 shop_id uuid,request_id uuid,k uuid,original jsonb,day_id uuid
);
do $fixture$
declare s uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
 r uuid:=gen_random_uuid(); k uuid:=gen_random_uuid(); started timestamptz;
begin
 insert into public.shops(id,name) values(s,'Counter backfill QA');
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA worker','fake',true);
 started:=greatest(clock_timestamp()-interval '10 minutes',
 ((date_trunc('day',(clock_timestamp() at time zone 'Africa/Cairo')-interval '6 hours')+interval '6 hours') at time zone 'Africa/Cairo'));
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id) values(d,s,'OPEN',started,w);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(r,s,k,repeat('a',64),repeat('b',64),'PICKUP','CASH','Legacy receipt','[{}]',100);
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(gen_random_uuid(),s,gen_random_uuid(),repeat('a',64),repeat('b',64),'PICKUP','CASH','Legacy receipt 2','[{}]',100);
 insert into online_scope_backfill_case values(s,r,k,public.read_tux_online_order_receipt_v1(r,s,k,repeat('a',64)),d);
end
$fixture$;
