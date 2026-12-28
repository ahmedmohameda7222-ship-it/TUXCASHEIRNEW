-- Isolated PostgreSQL regression. No remote writes or real customer data.
begin;
do $tracking_test$
declare
 s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid();
 r uuid:=gen_random_uuid(); r2 uuid:=gen_random_uuid(); r3 uuid:=gen_random_uuid(); r4 uuid:=gen_random_uuid();
 k uuid:=gen_random_uuid(); k2 uuid:=gen_random_uuid(); k3 uuid:=gen_random_uuid();
 a jsonb; b jsonb; c jsonb; t jsonb; n integer;
begin
 insert into public.shops(id,name) values(s,'Menu guest QA'),(s2,'Other Menu guest QA');
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor)
 values(r,s,k,repeat('a',64),repeat('b',64),'PICKUP','CASH','Sensitive guest name','01012345678','[{}]',100);
 a:=public.read_tux_online_order_receipt_v1(r,s,k,repeat('a',64));
 if a->>'orderNumber' is distinct from 'ON-1' or a->>'trackingToken' !~ '^[a-f0-9]{64}$' then raise exception 'First ON receipt invalid';end if;
 if a is distinct from public.read_tux_online_order_receipt_v1(r,s,k,repeat('a',64)) then raise exception 'Idempotent receipt changed';end if;
 if public.read_tux_online_order_receipt_v1(r,s2,k,repeat('a',64)) is not null or public.read_tux_online_order_receipt_v1(r,s,k,repeat('c',64)) is not null then raise exception 'Wrong scope leaked receipt';end if;
 begin
   insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
   values(r2,s,k,repeat('a',64),repeat('b',64),'PICKUP','CASH','Duplicate','[{}]',100);
   raise exception 'duplicate order accepted';
 exception when unique_violation then null;end;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(r3,s,k2,repeat('a',64),repeat('b',64),'PICKUP','CASH','Second','[{}]',100),
       (r4,s2,k3,repeat('a',64),repeat('b',64),'PICKUP','CASH','Other','[{}]',100);
 b:=public.read_tux_online_order_receipt_v1(r3,s,k2,repeat('a',64));
 c:=public.read_tux_online_order_receipt_v1(r4,s2,k3,repeat('a',64));
 if b->>'orderNumber' is distinct from 'ON-2' or c->>'orderNumber' is distinct from 'ON-1' or a->>'trackingToken'=b->>'trackingToken' then raise exception 'Duplicate increment or shop isolation failed';end if;
 t:=public.read_tux_online_order_tracking_v1(a->>'trackingToken',repeat('d',64));
 if t->>'status' is distinct from 'SUBMITTED' or t->>'orderNumber' is distinct from 'ON-1' or t::text like '%Sensitive guest%' or t::text like '%01012345678%' or t ? 'trackingToken' or t ? 'requestId' then raise exception 'Tracking disclosure or status invalid'; end if;
 if public.read_tux_online_order_tracking_v1(repeat('e',64),repeat('d',64)) is not null then raise exception 'Unknown capability exposed order';end if;
 update public.online_order_requests set status='REJECTED',rejection_reason='Private staff note',resolved_at=now(),updated_at=now() where id=r;
 t:=public.read_tux_online_order_tracking_v1(a->>'trackingToken',repeat('d',64));
 if t->>'status' is distinct from 'REJECTED' or t::text like '%Private staff note%' then raise exception 'Rejected status leaked private reason';end if;
 for n in 4..120 loop perform public.read_tux_online_order_tracking_v1(a->>'trackingToken',repeat('d',64));end loop;
 begin
  perform public.read_tux_online_order_tracking_v1(a->>'trackingToken',repeat('d',64));
  raise exception 'Tracking rate limit missing';
 exception when others then if sqlerrm not like '%TUX_ONLINE_TRACKING_RATE_LIMITED%' then raise;end if;end;
 if has_function_privilege('anon','public.read_tux_online_order_receipt_v1(uuid,uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','public.read_tux_online_order_tracking_v1(text,text)','execute')
 or not has_function_privilege('service_role','public.read_tux_online_order_tracking_v1(text,text)','execute') then raise exception 'Tracking RPC grants incorrect';end if;
 raise notice 'PASS: natural ON sequence, duplicate rollback, stable replay, shop isolation, opaque capability, minimal status, rate and grants';
end $tracking_test$;
rollback;
