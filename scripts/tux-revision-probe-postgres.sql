-- Disposable fixture, all credentials synthetic.
insert into public.shops(id,name) values
 ('10000000-0000-0000-0000-000000000001','Revision QA A'),
 ('10000000-0000-0000-0000-000000000002','Revision QA B');
insert into public.businesses(id,name) values
 ('11000000-0000-0000-0000-000000000001','Revision QA A'),
 ('11000000-0000-0000-0000-000000000002','Revision QA B');
insert into public.business_shops(business_id,shop_id) values
 ('11000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001'),
 ('11000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002');
insert into public.business_employees(id,business_id,display_name,role,pin_lookup_hash,pin_hash) values
 ('12000000-0000-0000-0000-000000000001','11000000-0000-0000-0000-000000000001','Owner synthetic','OWNER',repeat('1',64),'fake'),
 ('12000000-0000-0000-0000-000000000002','11000000-0000-0000-0000-000000000002','Owner synthetic','OWNER',repeat('2',64),'fake');
insert into public.admin_sessions(business_id,employee_id,token_hash,csrf_token_hash,expires_at) values
 ('11000000-0000-0000-0000-000000000001','12000000-0000-0000-0000-000000000001',repeat('a',64),repeat('c',64),now()+interval '1 hour'),
 ('11000000-0000-0000-0000-000000000002','12000000-0000-0000-0000-000000000002',repeat('b',64),repeat('c',64),now()+interval '1 hour');
insert into auth.users(id) values ('13000000-0000-0000-0000-000000000001'),('13000000-0000-0000-0000-000000000002');
insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values
 (gen_random_uuid(),'10000000-0000-0000-0000-000000000001','13000000-0000-0000-0000-000000000001','OPERATIONS_DEVICE',true),
 (gen_random_uuid(),'10000000-0000-0000-0000-000000000002','13000000-0000-0000-0000-000000000002','OPERATIONS_DEVICE',true);
insert into public.devices(id,shop_id,label,auth_user_id,active) values
 ('14000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Device A','13000000-0000-0000-0000-000000000001',true),
 ('14000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','Device B','13000000-0000-0000-0000-000000000002',true);
begin;
insert into public.workers(id,shop_id,display_name,pin_hash) values
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Synthetic A','synthetic'),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Synthetic B','synthetic');
update public.workers set display_name='Changed' where id='20000000-0000-0000-0000-000000000001';
commit;
do $$
declare a jsonb; o jsonb; b jsonb;
begin
 a:=public.read_tux_admin_revision_probe_v1(repeat('a',64));
 b:=public.read_tux_admin_revision_probe_v1(repeat('b',64));
 o:=public.read_tux_operations_revision_probe_v1('13000000-0000-0000-0000-000000000001','14000000-0000-0000-0000-000000000001');
 if a->>'shopId' is distinct from '10000000-0000-0000-0000-000000000001'
 or b->>'shopId' is distinct from '10000000-0000-0000-0000-000000000002'
 or a#>>'{scopes,staff}' is distinct from '2'
 or b#>>'{scopes,staff}' is distinct from '1'
 or a#>>'{scopes,orders}' is distinct from '0'
 or o#>>'{scopes,staff}' is distinct from '2'
 or (o->'scopes')?'finance' or (o->'scopes')?'customers'
 or (select count(*) from jsonb_object_keys(a->'scopes'))<>8
 or (select count(*) from jsonb_object_keys(o->'scopes'))<>6 then raise exception 'incorrect scoped map: %, %, %',a,b,o; end if;
 if exists(select from private.tux_invalidation_pending) then raise exception 'queue leak';end if;
 if public.read_tux_admin_revision_probe_v1(repeat('x',64)) is not null or
 public.read_tux_operations_revision_probe_v1('13000000-0000-0000-0000-000000000002','14000000-0000-0000-0000-000000000001') is not null then raise exception 'authorization leak';end if;
 if has_function_privilege('authenticated','public.read_tux_admin_revision_probe_v1(text)','EXECUTE') or
 has_function_privilege('anon','public.read_tux_operations_revision_probe_v1(uuid,uuid)','EXECUTE') or
 has_function_privilege('service_role','private.tux_read_revision_map_v1(uuid,text[])','EXECUTE') then raise exception 'unsafe RPC grants';end if;
end $$;
begin;
update public.workers set display_name='Rolled back' where id='20000000-0000-0000-0000-000000000001';
rollback;
do $$ begin
 if public.read_tux_admin_revision_probe_v1(repeat('a',64))#>>'{scopes,staff}' is distinct from '2' then raise exception 'rollback advanced revision';end if;
end $$;
update public.workers set display_name='Committed' where id='20000000-0000-0000-0000-000000000001';
do $$ begin
 if public.read_tux_admin_revision_probe_v1(repeat('a',64))#>>'{scopes,staff}' is distinct from '3' then raise exception 'committed revision did not advance';end if;
 if public.read_tux_admin_revision_probe_v1(repeat('b',64))#>>'{scopes,staff}' is distinct from '1' then raise exception 'other shop changed';end if;
end $$;
-- Public delivery release is independently versioned and must wake the
-- exact configuration scope without exposing its contents or another shop.
begin;
insert into private.public_delivery_release(shop_id,enabled,version)
values('10000000-0000-0000-0000-000000000001',false,1);
update private.public_delivery_release set enabled=true,version=2
where shop_id='10000000-0000-0000-0000-000000000001';
commit;
do $$ begin
 if public.read_tux_admin_revision_probe_v1(repeat('a',64))#>>'{scopes,configuration}' is distinct from '1' or
 public.read_tux_admin_revision_probe_v1(repeat('b',64))#>>'{scopes,configuration}' is distinct from '0' then
 raise exception 'delivery release did not advance exact configuration scope';end if;
end $$;
begin;
update private.public_delivery_release set enabled=false,version=3
where shop_id='10000000-0000-0000-0000-000000000001';
rollback;
do $$ begin
 if public.read_tux_admin_revision_probe_v1(repeat('a',64))#>>'{scopes,configuration}' is distinct from '1' then
 raise exception 'rolled-back delivery release advanced config revision';end if;
end $$;
update private.public_delivery_release set enabled=false,version=3
where shop_id='10000000-0000-0000-0000-000000000001';
do $$ begin
 if public.read_tux_admin_revision_probe_v1(repeat('a',64))#>>'{scopes,configuration}' is distinct from '2' or
 public.read_tux_admin_revision_probe_v1(repeat('b',64))#>>'{scopes,configuration}' is distinct from '0' then
 raise exception 'committed delivery release did not advance exact configuration scope';end if;
end $$;
select 'PASS delivery release configuration revision, transaction coalescing, rollback and shop scope' result;
update public.admin_sessions set revoked_at=now() where token_hash=repeat('a',64);
update public.shop_memberships set active=false where auth_user_id='13000000-0000-0000-0000-000000000001';
do $$ begin
 if public.read_tux_admin_revision_probe_v1(repeat('a',64)) is not null or
 public.read_tux_operations_revision_probe_v1('13000000-0000-0000-0000-000000000001','14000000-0000-0000-0000-000000000001') is not null then raise exception 'revoked identity allowed';end if;
end $$;
select 'PASS scoped Admin/Operations revision probe' result;
