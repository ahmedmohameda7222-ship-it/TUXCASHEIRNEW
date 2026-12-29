do $verify$
declare fixture record; r uuid:=gen_random_uuid(); k uuid:=gen_random_uuid(); scope text;
begin
 select * into fixture from online_scope_backfill_case;
 if fixture.original is distinct from public.read_tux_online_order_receipt_v1(fixture.request_id,fixture.shop_id,fixture.k,repeat('a',64)) then raise exception 'Historical number/token changed';end if;
 select number_scope into scope from private.tux_online_order_public_tracking where request_id=fixture.request_id;
 if (select last_number from private.tux_online_order_daily_counters where shop_id=fixture.shop_id and number_scope=scope)<>2 then raise exception 'Historical max seed incorrect';end if;
 insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor)
 values(r,fixture.shop_id,k,repeat('a',64),repeat('b',64),'PICKUP','CASH','New after migration','[{}]',100);
 if public.read_tux_online_order_receipt_v1(r,fixture.shop_id,k,repeat('a',64))->>'orderNumber' is distinct from 'ON-3' then raise exception 'Migration reset an active sequence';end if;
end
$verify$;
