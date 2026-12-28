do $edge$
declare f record; w uuid; ot uuid; stamp timestamptz; e uuid:=gen_random_uuid(); n bigint;
begin
 select * into strict f from counter_backfill_fixture;
 if (select last_allocated_display_order_no from public.business_days where id=f.open_id)<>3
 or (select last_allocated_display_order_no from public.business_days where id=f.closed_id)<>0
 or (select last_allocated_display_order_no from public.business_days where id=f.high_day)<>99 then raise exception 'Backfill scope or monotonicity failed';end if;
 select started_by_worker_id,started_at into w,stamp from public.business_days where id=f.closed_id;
 select id into ot from public.order_types where shop_id=f.shop_id;
 -- Legacy late closed-day row must not rewrite authoritative closure.
 insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,done_at)
 values(gen_random_uuid(),f.shop_id,f.closed_id,7,'counter-closed-late','POS','DONE',w,'QA',ot,'Take Away','TAKE_AWAY',100,100,stamp,stamp,stamp);
 if (select last_allocated_display_order_no from public.business_days where id=f.closed_id)<>0 then raise exception 'Late closed order rewrote closed day';end if;
 select started_by_worker_id,started_at into w,stamp from public.business_days where id=f.open_id;
 begin
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,done_at)
  values(e,f.shop_id,f.open_id,9007199254740992,'counter-overflow','POS','DONE',w,'QA',ot,'Take Away','TAKE_AWAY',100,100,stamp,stamp,stamp);
  raise exception 'Expected overflow refusal';
 exception when raise_exception then if sqlerrm<>'TUX_RECEIPT_COUNTER_OVERFLOW' then raise;end if;end;
 if exists(select 1 from public.orders where id=e) or (select last_allocated_display_order_no from public.business_days where id=f.open_id)<>3 then raise exception 'Overflow partly committed';end if;
 begin
  insert into public.orders(id,shop_id,business_day_id,display_order_no,idempotency_key,source,status,operator_worker_id,operator_name_snapshot,order_type_id,order_type_label_snapshot,order_type_behavior_snapshot,items_subtotal_minor,total_minor,created_at,updated_at,done_at)
  values(e,f.shop_id,f.high_day,101,'counter-foreign','POS','DONE',w,'QA',ot,'Take Away','TAKE_AWAY',100,100,stamp,stamp,stamp);
  raise exception 'Expected foreign-day refusal';
 exception when foreign_key_violation then null; when raise_exception then if sqlerrm not like 'TUX_BUSINESS_DAY_SHOP_CONFLICT%' then raise;end if;end;
 if exists(select 1 from public.orders where id=e) or (select last_allocated_display_order_no from public.business_days where id=f.high_day)<>99 then raise exception 'Foreign day partly committed';end if;
 raise notice 'PASS open-day backfill, high configured counter preserved, closed late history unchanged, overflow/foreign scope fail closed';
end
$edge$;
