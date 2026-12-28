-- Isolated PostgreSQL, full migration chain. No real orders/users.
begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users(id,email,email_confirmed_at) values
 ('c5100000-0000-4000-8000-000000000001','a@example.invalid',now()),
 ('c5100000-0000-4000-8000-000000000002','b@example.invalid',now()),
 ('c5100000-0000-4000-8000-000000000003','unverified@example.invalid',null);
insert into public.shops(id,name) values('c5100000-0000-4000-8000-000000000010','Customer tracking QA');
insert into public.menu_customer_profiles(user_id,name,contact_number) values
 ('c5100000-0000-4000-8000-000000000001','A','01012345678'),
 ('c5100000-0000-4000-8000-000000000002','B','01012345678');
insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,customer_auth_user_id)
values
 ('c5100000-0000-4000-8000-000000000021','c5100000-0000-4000-8000-000000000010','c5100000-0000-4000-8000-000000000031',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private guest','01012345678','[{"productName":"Guest Burger","quantity":1}]',100,null),
 ('c5100000-0000-4000-8000-000000000022','c5100000-0000-4000-8000-000000000010','c5100000-0000-4000-8000-000000000032',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private A','01012345678','[{"productName":"A Burger","quantity":1}]',200,'c5100000-0000-4000-8000-000000000001'),
 ('c5100000-0000-4000-8000-000000000023','c5100000-0000-4000-8000-000000000010','c5100000-0000-4000-8000-000000000033',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private B','01012345678','[{"productName":"B Burger","quantity":1}]',300,'c5100000-0000-4000-8000-000000000002');
do $$begin
 if has_function_privilege('anon','public.read_tux_menu_customer_order_tracking_v1(text)','execute')
 or has_function_privilege('service_role','public.read_tux_menu_customer_order_tracking_v1(text)','execute')
 or not has_function_privilege('authenticated','public.read_tux_menu_customer_order_tracking_v1(text)','execute') then raise exception 'Tracking ACL incorrect';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','c5100000-0000-4000-8000-000000000001',true);
do $$declare t jsonb;begin
 t:=public.read_tux_menu_customer_order_tracking_v1('ON-2');
 if t is null or t->>'status'<>'SUBMITTED' or t->>'orderNumber'<>'ON-2'
 or t::text ~ 'trackingToken|requestId|customer|Private A|01012345678|Burger' then raise exception 'Owner projection invalid: %',t;end if;
 if public.read_tux_menu_customer_order_tracking_v1('ON-1') is not null or public.read_tux_menu_customer_order_tracking_v1('ON-3') is not null
 or public.read_tux_menu_customer_order_tracking_v1('ON-9223372036854775808') is not null
 or public.read_tux_menu_customer_order_tracking_v1('ON-1 OR 1=1') is not null then raise exception 'Unauthorized or malformed reference returned';end if;
end $$;
select set_config('request.jwt.claim.sub','c5100000-0000-4000-8000-000000000002',true);
do $$begin
 if public.read_tux_menu_customer_order_tracking_v1('ON-2') is not null
 or public.read_tux_menu_customer_order_tracking_v1('ON-3')->>'status'<>'SUBMITTED' then raise exception 'Same-phone outsider can access first account';end if;
end $$;
select set_config('request.jwt.claim.sub','c5100000-0000-4000-8000-000000000003',true);
do $$begin
 begin perform public.read_tux_menu_customer_order_tracking_v1('ON-2');raise exception 'Unverified access';exception when insufficient_privilege then null;end;
end $$;
reset role;
rollback;
