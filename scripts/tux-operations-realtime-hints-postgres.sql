-- Test-only, shares disposable shops from Admin acceptance run.
insert into auth.users(id) values('a2500000-0000-4000-8000-000000000001'),('a2500000-0000-4000-8000-000000000002');
insert into public.shop_memberships(id,shop_id,auth_user_id,role,active) values
 ('a2600000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','a2500000-0000-4000-8000-000000000001','OPERATIONS_DEVICE',true),
 ('a2600000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000002','a2500000-0000-4000-8000-000000000002','OPERATIONS_DEVICE',true);
insert into public.devices(id,shop_id,label,auth_user_id,active) values
 ('a2700000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','QA A','a2500000-0000-4000-8000-000000000001',true),
 ('a2700000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000002','QA B','a2500000-0000-4000-8000-000000000002',true);
do $$declare a jsonb;b jsonb;begin
 a:=public.issue_tux_operations_realtime_capability_v1('a2500000-0000-4000-8000-000000000001','a2700000-0000-4000-8000-000000000001',clock_timestamp()+interval '60 seconds');
 b:=public.issue_tux_operations_realtime_capability_v1('a2500000-0000-4000-8000-000000000002','a2700000-0000-4000-8000-000000000002',clock_timestamp()+interval '1 hour');
 if a->>'topic' !~ '^tux:operations:hint:[0-9a-f]{64}$' or a->>'topic'=b->>'topic' or (a->>'expiresIn')::int not between 50 and 60 or (b->>'expiresIn')::int not between 110 and 120 then raise exception 'lease not bounded';end if;
 if public.issue_tux_operations_realtime_capability_v1('a2500000-0000-4000-8000-000000000002','a2700000-0000-4000-8000-000000000001',clock_timestamp()+interval '1 hour') is not null then raise exception 'foreign device authorized';end if;
 if public.issue_tux_operations_realtime_capability_v1('a2500000-0000-4000-8000-000000000001','a2700000-0000-4000-8000-000000000001',clock_timestamp()-interval '1 second') is not null then raise exception 'expired JWT authorized';end if;
 if has_function_privilege('anon','public.issue_tux_operations_realtime_capability_v1(uuid,uuid,timestamptz)','execute') or has_function_privilege('authenticated','public.issue_tux_operations_realtime_capability_v1(uuid,uuid,timestamptz)','execute') or has_table_privilege('anon','private.tux_operations_realtime_leases','select') then raise exception 'unsafe privileges';end if;
 perform set_config('tux.fixture.ops_a',a->>'topic',false);perform set_config('tux.fixture.ops_b',b->>'topic',false);
end$$;
begin;
update public.workers set display_name='Ops wake' where id='a2400000-0000-4000-8000-000000000001';
update public.workers set display_name='Ops wake twice' where id='a2400000-0000-4000-8000-000000000001';
commit;
do $$begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.ops_a'))<>1 or exists(select from realtime.messages where topic=current_setting('tux.fixture.ops_b')) then raise exception 'wrong fanout';end if;end$$;
set role anon;
do $$begin
 perform set_config('realtime.topic',current_setting('tux.fixture.ops_a'),false);
 if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.ops_a'))<>1 or exists(select from realtime.messages where topic like 'tux:admin:hint:%' or topic=current_setting('tux.fixture.ops_b')) then raise exception 'wrong private scope';end if;
 begin insert into realtime.messages(topic,event,payload) values(current_setting('tux.fixture.ops_a'),'invalidate','{}');raise exception 'client publisher allowed';exception when insufficient_privilege then null;end;
 update realtime.messages set payload='{}' where topic=current_setting('tux.fixture.ops_a');if found then raise exception 'client updated hint';end if;
 delete from realtime.messages where topic=current_setting('tux.fixture.ops_a');if found then raise exception 'client deleted hint';end if;
end$$;
reset role;
-- Expired socket cannot continue receiving. Reissue rotates before traffic resumes.
update private.tux_operations_realtime_leases set expires_at=clock_timestamp()-interval '1 second' where device_id='a2700000-0000-4000-8000-000000000001';
update public.workers set display_name='Expired operation topic' where id='a2400000-0000-4000-8000-000000000001';
do $$declare r jsonb;begin
 if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.ops_a'))<>1 then raise exception 'expired topic still received';end if;
 r:=public.issue_tux_operations_realtime_capability_v1('a2500000-0000-4000-8000-000000000001','a2700000-0000-4000-8000-000000000001',clock_timestamp()+interval '1 hour');
 if r->>'topic'=current_setting('tux.fixture.ops_a') then raise exception 'expired topic not rotated';end if;
 perform set_config('tux.fixture.ops_a_new',r->>'topic',false);
end$$;
select set_config('tux.fixture.broadcast_failure','yes',false);
update public.workers set display_name='Operation provider error committed' where id='a2400000-0000-4000-8000-000000000001';
select set_config('tux.fixture.broadcast_failure','no',false);
do $$begin
 if (select display_name from public.workers where id='a2400000-0000-4000-8000-000000000001')<>'Operation provider error committed' or exists(select from realtime.messages where topic=current_setting('tux.fixture.ops_a_new')) then raise exception 'provider failure rolled back canonical or sent signal';end if;
end$$;
update public.workers set display_name='Operation provider recovered' where id='a2400000-0000-4000-8000-000000000001';
do $$begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.ops_a_new'))<>1 then raise exception 'provider recovery missing';end if;end$$;
update public.devices set active=false where id='a2700000-0000-4000-8000-000000000001';
update public.workers set display_name='Device revoked' where id='a2400000-0000-4000-8000-000000000001';
do $$begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.ops_a'))<>1 or (select count(*) from realtime.messages where topic=current_setting('tux.fixture.ops_a_new'))<>1 or public.issue_tux_operations_realtime_capability_v1('a2500000-0000-4000-8000-000000000001','a2700000-0000-4000-8000-000000000001',clock_timestamp()+interval '1 hour') is not null then raise exception 'revoked device still authorized';end if;end$$;
update public.shop_memberships set active=false where id='a2600000-0000-4000-8000-000000000002';
insert into public.workers(id,shop_id,display_name,pin_hash) values('a2400000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000002','Revoked membership','fake');
do $$begin if exists(select from realtime.messages where topic=current_setting('tux.fixture.ops_b')) then raise exception 'revoked membership got hint';end if;end$$;
select 'PASS Operations private lease JWT/tenant/RLS/revocation/coalescing' result;
