-- Disposable DB only: executed before migration, then verified separately.
create temp table counter_backfill_fixture (shop_id uuid, open_id uuid, closed_id uuid, high_day uuid, high_shop uuid, order_id uuid) on commit preserve rows;
do $fixture$
declare
 s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); w2 uuid:=gen_random_uuid();
 open_day uuid:=gen_random_uuid(); closed_day uuid:=gen_random_uuid(); high_day uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); ot2 uuid:=gen_random_uuid(); order_id uuid:=gen_random_uuid(); stamp timestamptz:=now()-interval '10 minutes';
begin
 insert into public.shops(id,name) values(s,'Counter backfill QA'),(s2,'Counter high QA');
 insert into public.workers(id,shop_id,display_name,pin_hash,active) values(w,s,'QA worker','fake',true),(w2,s2,'QA worker2','fake',true);
 insert into public.order_types(id,shop_id,name,behavior,sort_order) values(ot,s,'Take Away','TAKE_AWAY',0),(ot2,s2,'Take Away','TAKE_AWAY',0);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(open_day,s,'OPEN',stamp,w,0),(high_day,s2,'OPEN',stamp,w2,99);
 insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,ended_at,ended_by_worker_id,last_allocated_display_order_no) values(closed_day,s,'CLOSED',stamp-interval '2 hours',w,stamp-interval '1 hour',w,0);
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,
 operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,
 items_subtotal_minor,total_minor,created_at,updated_at,done_at)
 values(order_id,s,open_day,3,'counter-backfill-open','POS','DONE',w,'QA',ot,'Take Away','TAKE_AWAY',100,100,stamp,stamp,stamp);
 insert into counter_backfill_fixture values(s,open_day,closed_day,high_day,s2,order_id);
end
$fixture$;
