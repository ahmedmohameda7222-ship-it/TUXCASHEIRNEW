-- Run only against the test-only realtime schema on disposable PG.
insert into public.shops(id,name) values('a2000000-0000-4000-8000-000000000001','Realtime QA A'),('a2000000-0000-4000-8000-000000000002','Realtime QA B');
insert into public.businesses(id,name) values('a2100000-0000-4000-8000-000000000001','Realtime QA A'),('a2100000-0000-4000-8000-000000000002','Realtime QA B');
insert into public.business_shops(business_id,shop_id) values('a2100000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001'),('a2100000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000002');
insert into public.business_employees(id,business_id,display_name,role,pin_lookup_hash,pin_hash) values
 ('a2200000-0000-4000-8000-000000000001','a2100000-0000-4000-8000-000000000001','QA A','OWNER',repeat('3',64),'fake'),
 ('a2200000-0000-4000-8000-000000000002','a2100000-0000-4000-8000-000000000002','QA B','OWNER',repeat('4',64),'fake'),
 ('a2200000-0000-4000-8000-000000000003','a2100000-0000-4000-8000-000000000001','QA C','OWNER',repeat('5',64),'fake');
insert into public.admin_sessions(id,business_id,employee_id,token_hash,csrf_token_hash,expires_at) values
 ('a2300000-0000-4000-8000-000000000001','a2100000-0000-4000-8000-000000000001','a2200000-0000-4000-8000-000000000001',repeat('d',64),repeat('c',64),now()+interval '1 hour'),
 ('a2300000-0000-4000-8000-000000000002','a2100000-0000-4000-8000-000000000002','a2200000-0000-4000-8000-000000000002',repeat('e',64),repeat('c',64),now()+interval '1 hour'),
 ('a2300000-0000-4000-8000-000000000003','a2100000-0000-4000-8000-000000000001','a2200000-0000-4000-8000-000000000003',repeat('f',64),repeat('c',64),now()+interval '1 hour');
do $$declare a jsonb;b jsonb;c jsonb;begin
 a:=public.issue_tux_admin_realtime_capability_v1(repeat('d',64),repeat('c',64));b:=public.issue_tux_admin_realtime_capability_v1(repeat('e',64),repeat('c',64));c:=public.issue_tux_admin_realtime_capability_v1(repeat('f',64),repeat('c',64));
 if a->>'topic' !~ '^tux:admin:hint:[0-9a-f]{64}$' or a->>'topic'=b->>'topic' or a->>'topic'=c->>'topic' or a->>'shopId' is distinct from 'a2000000-0000-4000-8000-000000000001' or (a->>'expiresIn')::int not between 100 and 120 then raise exception 'lease invalid';end if;
 if a->>'topic' is distinct from public.issue_tux_admin_realtime_capability_v1(repeat('d',64),repeat('c',64))->>'topic' then raise exception 'early renewal changed topic';end if;
 if public.issue_tux_admin_realtime_capability_v1(repeat('d',64),repeat('9',64)) is not null or public.issue_tux_admin_realtime_capability_v1(repeat('9',64),repeat('c',64)) is not null then raise exception 'token/CSRF fence missing';end if;
 if has_function_privilege('anon','public.issue_tux_admin_realtime_capability_v1(text,text)','execute') or has_function_privilege('authenticated','public.issue_tux_admin_realtime_capability_v1(text,text)','execute') or has_function_privilege('anon','private.tux_publish_admin_hint_v1(uuid)','execute') or has_table_privilege('anon','private.tux_admin_realtime_leases','select') then raise exception 'unsafe privileges';end if;
 perform set_config('tux.fixture.topic_a',a->>'topic',false);perform set_config('tux.fixture.topic_b',b->>'topic',false);perform set_config('tux.fixture.topic_c',c->>'topic',false);
end $$;
begin;
insert into public.workers(id,shop_id,display_name,pin_hash) values('a2400000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','QA worker','fake');
update public.workers set display_name='Changed' where id='a2400000-0000-4000-8000-000000000001';
commit;
do $$begin
 if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_a'))<>1 or (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_c'))<>1 or exists(select from realtime.messages where topic=current_setting('tux.fixture.topic_b')) then raise exception 'fanout not coalesced or crossed shops';end if;
 if exists(select from realtime.messages where payload<>'{"kind":"invalidate"}'::jsonb or event<>'invalidate' or private is distinct from true) then raise exception 'data disclosure/public message';end if;
end$$;
set role anon;
do $$begin
 perform set_config('realtime.topic',current_setting('tux.fixture.topic_a'),false);
 if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_a'))<>1 or exists(select from realtime.messages where topic=current_setting('tux.fixture.topic_c')) then raise exception 'RLS cross-topic/no valid read';end if;
 begin insert into realtime.messages(topic,event,payload) values(current_setting('tux.fixture.topic_a'),'invalidate','{}');raise exception 'client publisher allowed';exception when insufficient_privilege then null;end;
 update realtime.messages set payload='{}' where topic=current_setting('tux.fixture.topic_a');if found then raise exception 'client updated protected hint';end if;
 delete from realtime.messages where topic=current_setting('tux.fixture.topic_a');if found then raise exception 'client deleted protected hint';end if;
 perform set_config('realtime.topic','tux:admin:hint:'||repeat('0',64),false);
 if exists(select from realtime.messages where topic like 'tux:admin:hint:%') then raise exception 'unknown topic enumerated hints';end if;
end$$;
reset role;
-- A stale connected topic must receive no more hints after revocation, while C continues.
update public.admin_sessions set revoked_at=now() where id='a2300000-0000-4000-8000-000000000001';
update public.workers set display_name='After revoke' where id='a2400000-0000-4000-8000-000000000001';
do $$begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_a'))<>1 or (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_c'))<>2 or public.issue_tux_admin_realtime_capability_v1(repeat('d',64),repeat('c',64)) is not null then raise exception 'revoked received or reissued';end if;end$$;
-- Expired capability cannot receive or read even with live owner session; new lease rotates.
update private.tux_admin_realtime_leases set expires_at=now()-interval '1 second' where session_id='a2300000-0000-4000-8000-000000000003';
update public.workers set display_name='After expiry' where id='a2400000-0000-4000-8000-000000000001';
do $$declare t jsonb;begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_c'))<>2 then raise exception 'expired got hint';end if; t:=public.issue_tux_admin_realtime_capability_v1(repeat('f',64),repeat('c',64));if t->>'topic'=current_setting('tux.fixture.topic_c') then raise exception 'expired reused';end if;perform set_config('tux.fixture.topic_c2',t->>'topic',false);end$$;
-- A failed provider cannot change business commit/revision. Rollback must not emit.
begin;
update public.workers set display_name='Rollback' where id='a2400000-0000-4000-8000-000000000001';
rollback;
select set_config('tux.fixture.broadcast_failure','yes',false);
update public.workers set display_name='Provider failed, canonical saved' where id='a2400000-0000-4000-8000-000000000001';
select set_config('tux.fixture.broadcast_failure','no',false);
do $$begin if exists(select from realtime.messages where topic=current_setting('tux.fixture.topic_c2')) or (select display_name from public.workers where id='a2400000-0000-4000-8000-000000000001')<>'Provider failed, canonical saved' then raise exception 'provider failure/rollback affected canonical';end if;end$$;
update public.workers set display_name='Recovered' where id='a2400000-0000-4000-8000-000000000001';
do $$begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_c2'))<>1 then raise exception 'recovery hint missing';end if;end$$;
-- Revoked credential generation even without revoked_at.
update public.business_employees set credential_version=credential_version+1 where id='a2200000-0000-4000-8000-000000000003';
update public.workers set display_name='Credential rotated' where id='a2400000-0000-4000-8000-000000000001';
do $$begin if (select count(*) from realtime.messages where topic=current_setting('tux.fixture.topic_c2'))<>1 or public.issue_tux_admin_realtime_capability_v1(repeat('f',64),repeat('c',64)) is not null then raise exception 'rotated credentials permitted';end if;end$$;
select 'PASS private capability issue/RLS/coalescing/tenant/expiry/revoke/rotation/failure' result;
