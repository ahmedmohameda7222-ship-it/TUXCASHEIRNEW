begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
-- Dedicated isolated database; create exactly one live restaurant.
update public.shops set active=false;
insert into public.shops(id,name) values('cd000000-0000-4000-8000-000000000001','QA shop');
insert into public.businesses(id,name) values('cd000000-0000-4000-8000-000000000002','QA restaurant');
insert into public.business_shops(business_id,shop_id) values('cd000000-0000-4000-8000-000000000002','cd000000-0000-4000-8000-000000000001');
insert into public.business_employees(id,business_id,display_name,role) values
 ('cd000000-0000-4000-8000-000000000003','cd000000-0000-4000-8000-000000000002','Owner','OWNER'),
 ('cd000000-0000-4000-8000-000000000004','cd000000-0000-4000-8000-000000000002','Staff','STAFF');
insert into auth.users(id,email,email_confirmed_at) values
 ('cd000000-0000-4000-8000-000000000010','a@example.invalid',now()),
 ('cd000000-0000-4000-8000-000000000011','b@example.invalid',now());
insert into public.menu_customer_profiles(user_id,name,contact_number) values
 ('cd000000-0000-4000-8000-000000000010','A','01012345678'),
 ('cd000000-0000-4000-8000-000000000011','B','01012345678');
insert into public.menu_customer_saved_addresses(id,auth_user_id,address,building_number,latitude,longitude) values
 ('cd000000-0000-4000-8000-000000000020','cd000000-0000-4000-8000-000000000010','A first','12',29,31),
 ('cd000000-0000-4000-8000-000000000021','cd000000-0000-4000-8000-000000000010','A second','13',29,31),
 ('cd000000-0000-4000-8000-000000000022','cd000000-0000-4000-8000-000000000011','B secret','14',29,31);
insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,customer_auth_user_id)
values ('cd000000-0000-4000-8000-000000000030','cd000000-0000-4000-8000-000000000001','cd000000-0000-4000-8000-000000000031',repeat('a',64),repeat('b',64),'PICKUP','CASH','A','01012345678','[{"productName":"A Burger","quantity":1}]',100,'cd000000-0000-4000-8000-000000000010'),
 ('cd000000-0000-4000-8000-000000000032','cd000000-0000-4000-8000-000000000001','cd000000-0000-4000-8000-000000000033',repeat('a',64),repeat('b',64),'PICKUP','CASH','B','01012345678','[{"productName":"B Burger","quantity":1}]',100,'cd000000-0000-4000-8000-000000000011');
do $$declare result jsonb;begin
 if has_function_privilege('authenticated','public.admin_menu_customer_accounts_v1(uuid,uuid,text,integer,integer)','execute') or has_function_privilege('anon','public.admin_menu_customer_account_v1(uuid,uuid,uuid,integer,integer)','execute') then raise exception 'public access';end if;
 result:=public.admin_menu_customer_accounts_v1('cd000000-0000-4000-8000-000000000003','cd000000-0000-4000-8000-000000000001','01012345678',0,1);
 if (result->>'matching')::int<>2 or jsonb_array_length(result->'accounts')<>1 then raise exception 'directory paging failed %',result;end if;
 result:=public.admin_menu_customer_account_v1('cd000000-0000-4000-8000-000000000003','cd000000-0000-4000-8000-000000000001','cd000000-0000-4000-8000-000000000010',0,10);
 if jsonb_array_length(result->'addresses')<>2 or jsonb_array_length(result->'orders')<>1 or result::text like '%B secret%' or result::text like '%000000000032%' then raise exception 'account isolation failed %',result;end if;
 begin perform public.admin_menu_customer_accounts_v1('cd000000-0000-4000-8000-000000000004','cd000000-0000-4000-8000-000000000001','',0,10);raise exception 'staff bypass';exception when insufficient_privilege then null;end;
 insert into public.shops(id,name) values('cd000000-0000-4000-8000-000000000050','Second active shop');
 begin perform public.admin_menu_customer_accounts_v1('cd000000-0000-4000-8000-000000000003','cd000000-0000-4000-8000-000000000001','',0,10);raise exception 'ambiguous installation bypass';exception when insufficient_privilege then null;end;
end $$;
rollback;
