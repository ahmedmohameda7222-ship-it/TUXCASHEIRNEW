-- Run on isolated PostgreSQL with the complete migration chain only.
-- Native harnesses stub auth.users(id); add fixture columns in transaction.
begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users(id,email,email_confirmed_at) values
 ('c3300000-0000-4000-8000-000000000001','account-a@example.invalid',now()),
 ('c3300000-0000-4000-8000-000000000002','account-b@example.invalid',now()),
 ('c3300000-0000-4000-8000-000000000003','unverified@example.invalid',null);
insert into public.shops(id,name) values('c3300000-0000-4000-8000-000000000010','Customer account QA');
set local role authenticated;
select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000001',true);
insert into public.menu_customer_profiles(name,contact_number) values('A','01012345678');
update public.menu_customer_profiles set name='A revised' where user_id='c3300000-0000-4000-8000-000000000001';
do $$begin
 if (select count(*) from public.menu_customer_profiles where name='A revised')<>1 then raise exception 'A profile update failed';end if;
 begin
  update public.menu_customer_profiles set user_id='c3300000-0000-4000-8000-000000000002';
  raise exception 'Owner column writable';
 exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000002',true);
do $$begin
 if exists(select user_id from public.menu_customer_profiles) then raise exception 'B reads A profile';end if;
end $$;
-- Shared contact is allowed and never used as identity.
insert into public.menu_customer_profiles(name,contact_number) values('B','01012345678');
do $$begin
 if (select count(user_id) from public.menu_customer_profiles)<>1 then raise exception 'B sees another row';end if;
 if exists(select user_id from public.menu_customer_profiles where name='A revised') then raise exception 'Shared phone leaked A';end if;
end $$;
select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000003',true);
do $$begin
 begin insert into public.menu_customer_profiles(name,contact_number) values('Unverified','01012345678');
  raise exception 'Unverified profile insert accepted';exception when insufficient_privilege then null;end;
 begin perform public.read_tux_menu_customer_history_v1();
  raise exception 'Unverified history accepted';exception when insufficient_privilege then null;end;
end $$;
reset role;
-- Same phone on every order. Ownership comes only from the verified subject.
insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,normalized_phone,trusted_items,items_subtotal_minor,customer_auth_user_id,created_at)
values
 ('c3300000-0000-4000-8000-000000000021','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000031',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private guest','01012345678','[{"productName":"Guest Burger","quantity":1,"note":"secret note"}]',100,null,now()-interval '3 minutes'),
 ('c3300000-0000-4000-8000-000000000022','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000032',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private A','01012345678','[{"productName":"A Burger","quantity":2,"note":"private"}]',200,'c3300000-0000-4000-8000-000000000001',now()-interval '2 minutes'),
 ('c3300000-0000-4000-8000-000000000023','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000033',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private B','01012345678','[{"productName":"B Burger","quantity":1}]',300,'c3300000-0000-4000-8000-000000000002',now()-interval '1 minute'),
 ('c3300000-0000-4000-8000-000000000024','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000034',repeat('a',64),repeat('b',64),'PICKUP','CASH','Private A2','01012345678','[{"productName":"A Fries","quantity":1}]',400,'c3300000-0000-4000-8000-000000000001',now());
do $$declare receipt jsonb;begin
 begin
  update public.online_order_requests set customer_auth_user_id='c3300000-0000-4000-8000-000000000002'
   where id='c3300000-0000-4000-8000-000000000021';
  raise exception 'Guest was silently linked';
 exception when others then if sqlerrm<>'TUX_MENU_ORDER_OWNER_IMMUTABLE' then raise;end if;end;
 begin
  insert into public.online_order_requests(id,shop_id,idempotency_key,request_sha256,catalog_revision,fulfillment_preference,payment_preference,customer_name,trusted_items,items_subtotal_minor,customer_auth_user_id)
  values('c3300000-0000-4000-8000-000000000025','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000035',repeat('a',64),repeat('b',64),'PICKUP','CASH','Bad','[{}]',100,'c3300000-0000-4000-8000-000000000003');
  raise exception 'Unverified owner accepted';
 exception when others then if sqlerrm<>'TUX_MENU_ORDER_OWNER_NOT_VERIFIED' then raise;end if;end;
 receipt:=public.read_tux_online_order_receipt_v2('c3300000-0000-4000-8000-000000000022','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000032',repeat('a',64),'c3300000-0000-4000-8000-000000000001');
 if receipt->>'orderNumber' is distinct from 'ON-2' or receipt->>'trackingToken' !~ '^[a-f0-9]{64}$' then raise exception 'Owner receipt missing';end if;
 if public.read_tux_online_order_receipt_v1('c3300000-0000-4000-8000-000000000022','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000032',repeat('a',64)) is not null then raise exception 'Legacy receipt leaked account';end if;
 if public.read_tux_online_order_receipt_v2('c3300000-0000-4000-8000-000000000022','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000032',repeat('a',64),'c3300000-0000-4000-8000-000000000002') is not null then raise exception 'Wrong owner replay leaked capability';end if;
 if public.read_tux_online_order_receipt_v2('c3300000-0000-4000-8000-000000000021','c3300000-0000-4000-8000-000000000010','c3300000-0000-4000-8000-000000000031',repeat('a',64),'c3300000-0000-4000-8000-000000000001') is not null then raise exception 'Account replay linked guest';end if;
 if has_function_privilege('authenticated','public.read_tux_online_order_receipt_v2(uuid,uuid,uuid,text,uuid)','execute')
 or has_function_privilege('anon','public.read_tux_menu_customer_history_v1(timestamptz,uuid,integer)','execute')
 or not has_function_privilege('authenticated','public.read_tux_menu_customer_history_v1(timestamptz,uuid,integer)','execute') then raise exception 'Account RPC ACL invalid';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000001',true);
do $$declare h jsonb; h2 jsonb;begin
 h:=public.read_tux_menu_customer_history_v1(null,null,1);
 if jsonb_array_length(h->'orders')<>1 or h#>>'{orders,0,orderNumber}'<>'ON-4' or h->'nextCursor'='null'::jsonb then raise exception 'A history pagination failed: %',h;end if;
 h2:=public.read_tux_menu_customer_history_v1((h#>>'{nextCursor,createdAt}')::timestamptz,(h#>>'{nextCursor,requestId}')::uuid,1);
 if jsonb_array_length(h2->'orders')<>1 or h2#>>'{orders,0,orderNumber}'<>'ON-2' or h2->'nextCursor'<>'null'::jsonb then raise exception 'A history next page failed';end if;
 if (h||h2)::text ~ 'trackingToken|01012345678|Private|Guest Burger|B Burger|note|idempotency' then raise exception 'History leaked private data';end if;
 begin perform public.read_tux_menu_customer_history_v1(now(),null,20);
 raise exception 'Invalid cursor accepted';exception when invalid_parameter_value then null;end;
end $$;
select set_config('request.jwt.claim.sub','c3300000-0000-4000-8000-000000000002',true);
do $$declare h jsonb; t text; n bigint;begin
 h:=public.read_tux_menu_customer_history_v1();
 if jsonb_array_length(h->'orders')<>1 or h#>>'{orders,0,orderNumber}'<>'ON-3' or h::text ~ 'Guest Burger|A Burger|trackingToken|01012345678' then raise exception 'B history isolation failed';end if;
 begin perform 1 from public.online_order_requests;raise exception 'Direct request table read permitted';exception when insufficient_privilege then null;end;
 foreach t in array array['shops','shop_memberships','devices','operations_configuration_snapshots','orders','payments','inventory_movements','worker_ui_preferences','worker_menu_layouts'] loop
  if to_regclass('public.'||t) is not null then
   begin execute format('select count(*) from public.%I',t) into n;
    if n<>0 then raise exception 'Customer outsider can see % (% rows)',t,n;end if;
   exception when insufficient_privilege then null;end;
  end if;
 end loop;
 begin
  if private.has_active_shop_membership('c3300000-0000-4000-8000-000000000010') or private.is_active_operations_device('c3300000-0000-4000-8000-000000000010') then raise exception 'Customer became a privileged device';end if;
 exception when insufficient_privilege then null;end;
 if has_function_privilege(current_user,'public.read_tux_operations_revision_probe_v1(uuid,uuid)','execute') or has_function_privilege(current_user,'public.read_tux_operations_business_day_snapshot_v3(uuid,uuid,uuid)','execute') then raise exception 'Customer can execute privileged Operations RPC';end if;
 raise notice 'PASS: verified profile ownership, immutable guest/account binding, receipt replay fence, same-phone isolation, pagination and outsider read checks';
end $$;
reset role;
rollback;
