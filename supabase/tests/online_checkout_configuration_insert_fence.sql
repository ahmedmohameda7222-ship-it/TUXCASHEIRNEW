-- Actual canonical Admin publication + service-only online request insert.
-- No data remains beyond the isolated transaction.
begin;
do $$
declare b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); e uuid:=gen_random_uuid();
 ot uuid:=gen_random_uuid(); pm uuid:=gen_random_uuid(); stale_key uuid:=gen_random_uuid();
 fresh_id uuid:=gen_random_uuid(); legacy_id uuid:=gen_random_uuid(); r jsonb; before_version integer; after_version integer;
 before_row jsonb; version_column boolean;
begin
 insert into public.businesses(id,name) values(b,'Checkout version fence QA');
 insert into public.shops(id,name,active) values(s,'Checkout version fence QA',true);
 insert into public.business_shops(business_id,shop_id) values(b,s);
 insert into public.business_employees(id,business_id,display_name,role,active) values(e,b,'Owner','OWNER',true);
 insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,e,s);
 insert into public.order_types(id,shop_id,name,behavior,active,sort_order) values(ot,s,'Pickup','TAKE_AWAY',true,1);
 insert into public.payment_methods(id,shop_id,display_name,logic_type,requires_reconciliation,active,sort_order) values(pm,s,'Cash','CASH',true,true,1);
 r:=public.publish_shop_settings_v1(e,s,0);
 if r->>'ok' is distinct from 'true' then raise exception 'baseline publish failed: %',r;end if;
 before_version:=(r->>'operationsConfigurationVersion')::int;
 r:=public.upsert_shop_setting_override_v1(e,s,'checkout.taxBps','1400',null);
 if r->>'ok' is distinct from 'true' then raise exception 'Admin setting failed: %',r;end if;
 r:=public.publish_shop_settings_v1(e,s,1);
 if r->>'ok' is distinct from 'true' then raise exception 'second publish failed: %',r;end if;
 after_version:=(r->>'operationsConfigurationVersion')::int;
 if after_version<=before_version then raise exception 'fixture publication did not advance';end if;
 -- On the old schema the service Edge had no version argument and its stale
 -- validated payload really inserted. This branch is used as RED evidence.
 select exists(select 1 from information_schema.columns where table_schema='public' and table_name='online_order_requests' and column_name='checkout_configuration_version') into version_column;
 begin
  if version_column then
   insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,checkout_configuration_version,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor)
   values(gen_random_uuid(),s,s,stale_key,repeat('a',64),repeat('b',64),before_version,'PICKUP','CASH','QA stale','01012345678','[{}]',10000);
  else
   insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor)
   values(gen_random_uuid(),s,s,stale_key,repeat('a',64),repeat('b',64),'PICKUP','CASH','QA stale','01012345678','[{}]',10000);
  end if;
  raise exception 'STALE_CHECKOUT_WRITE_ACCEPTED';
 exception when raise_exception then
  if sqlerrm<>'TUX_CHECKOUT_CONFIG_CHANGED' then raise;end if;
 end;
 if exists(select 1 from public.online_order_requests where shop_id=s and idempotency_key=stale_key) then raise exception 'stale checkout persisted';end if;
 -- A current checkout with the same unused key succeeds; compatibility for a
 -- legacy Edge during deployment remains exactly as before (no field).
 insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,checkout_configuration_version,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor)
 values(fresh_id,s,s,stale_key,repeat('a',64),repeat('b',64),after_version,'PICKUP','CASH','QA fresh','01012345678','[{}]',10000);
 insert into public.online_order_requests(id,shop_id,requested_shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor)
 values(legacy_id,s,s,gen_random_uuid(),repeat('c',64),repeat('d',64),'PICKUP','CASH','QA legacy','01012345678','[{}]',10000);
 select to_jsonb(o) into before_row from public.online_order_requests o where id=fresh_id;
 r:=public.publish_shop_settings_v1(e,s,2);
 if r->>'ok' is distinct from 'true' then raise exception 'third publish failed: %',r;end if;
 if (select to_jsonb(o) from public.online_order_requests o where id=fresh_id) is distinct from before_row or not exists(select 1 from public.online_order_requests where id=legacy_id and checkout_configuration_version is null) then raise exception 'historic order mutated';end if;
 if has_table_privilege('anon','public.online_order_requests','INSERT') or has_table_privilege('authenticated','public.online_order_requests','INSERT') then raise exception 'untrusted direct insert grant';end if;
 if has_function_privilege('anon','private.guard_online_checkout_configuration_v1()','EXECUTE') or has_function_privilege('authenticated','private.guard_online_checkout_configuration_v1()','EXECUTE') or has_function_privilege('service_role','private.guard_online_checkout_configuration_v1()','EXECUTE') then raise exception 'private trigger exposed';end if;
end $$;
rollback;
