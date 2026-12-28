begin;
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users(id,email,email_confirmed_at) values ('c4400000-0000-4000-8000-000000000001','a@example.invalid',now()),('c4400000-0000-4000-8000-000000000002','b@example.invalid',now()),('c4400000-0000-4000-8000-000000000003','unverified@example.invalid',null);
set local role authenticated;
select set_config('request.jwt.claim.sub','c4400000-0000-4000-8000-000000000001',true);
insert into public.menu_customer_profiles(name,contact_number) values('A','01012345678');
do $$declare r public.menu_customer_saved_addresses; id uuid:='c4400000-0000-4000-8000-000000000010';begin
 r:=public.save_tux_menu_customer_address_v1(id,0,' Street ','12',null,null,29.9,31.2);if r.revision<>1 or r.address<>'Street' then raise exception 'Initial address failed';end if;
 r:=public.save_tux_menu_customer_address_v1(id,0,'Street','12',null,null,29.9,31.2);if r.revision<>1 then raise exception 'Retry duplicated address';end if;
 r:=public.save_tux_menu_customer_address_v1(id,1,'Street','12','3','Landmark',29.9,31.2);if r.revision<>2 then raise exception 'Revision update failed';end if;
 begin perform public.save_tux_menu_customer_address_v1(id,1,'Stale','12',null,null,29.9,31.2);raise exception 'Stale update permitted';exception when serialization_failure then null;end;
 begin update public.menu_customer_saved_addresses set address='Direct';raise exception 'Direct UPDATE permitted';exception when insufficient_privilege then null;end;
 begin perform public.save_tux_menu_customer_address_v1('c4400000-0000-4000-8000-000000000011',0,'Street','12',null,null,'NaN'::double precision,31.2);raise exception 'NaN accepted';exception when check_violation then null;end;
end $$;
select set_config('request.jwt.claim.sub','c4400000-0000-4000-8000-000000000002',true);
insert into public.menu_customer_profiles(name,contact_number) values('B','01012345678');
do $$begin
 if exists(select 1 from public.menu_customer_saved_addresses) then raise exception 'Cross-account read';end if;
 begin perform public.save_tux_menu_customer_address_v1('c4400000-0000-4000-8000-000000000010',2,'Stolen','12',null,null,29.9,31.2);raise exception 'Cross-account update';exception when serialization_failure then null;end;
 begin perform public.remove_tux_menu_customer_address_v1('c4400000-0000-4000-8000-000000000010',2);raise exception 'Cross-account delete';exception when serialization_failure then null;end;
end $$;
select set_config('request.jwt.claim.sub','c4400000-0000-4000-8000-000000000003',true);
do $$begin begin perform public.save_tux_menu_customer_address_v1('c4400000-0000-4000-8000-000000000020',0,'Street','12',null,null,29.9,31.2);raise exception 'Unverified user saved address';exception when insufficient_privilege then null;end;end $$;
select set_config('request.jwt.claim.sub','c4400000-0000-4000-8000-000000000001',true);
do $$declare id uuid:='c4400000-0000-4000-8000-000000000010';begin
 perform public.remove_tux_menu_customer_address_v1(id,2);perform public.remove_tux_menu_customer_address_v1(id,2);
 if exists(select 1 from public.menu_customer_saved_addresses) then raise exception 'Remove failed';end if;
 begin perform public.save_tux_menu_customer_address_v1(id,0,'Street','12',null,null,29.9,31.2);raise exception 'Deleted ID resurrected';exception when serialization_failure then null;end;
end $$;
reset role;
do $$begin
 if has_function_privilege('anon','public.save_tux_menu_customer_address_v1(uuid,bigint,text,text,text,text,double precision,double precision)','execute') or has_function_privilege('anon','public.remove_tux_menu_customer_address_v1(uuid,bigint)','execute') then raise exception 'Anon may mutate addresses';end if;
 raise notice 'PASS: address owner isolation, verified email fence, revision/idempotence, tombstone, invalid location, direct write denial';
end $$;
rollback;
