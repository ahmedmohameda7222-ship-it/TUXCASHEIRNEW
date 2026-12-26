-- Disposable test only. Owner profile commands use real SQL identities and audit/session references.
begin;
do $$
declare
  b uuid:=gen_random_uuid(); b2 uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid();
  e uuid:=gen_random_uuid(); admin_id uuid:=gen_random_uuid(); foreign_owner uuid:=gen_random_uuid(); new_id uuid;
  pin1 text:=repeat('a',64); pin2 text:=repeat('b',64); pin3 text:=repeat('c',64);
  verifier text:='pbkdf2-sha256$210000$'||repeat('a',32)||'$'||repeat('b',64);
  r jsonb; sid uuid; historic uuid; n bigint;
begin
  insert into public.businesses(id,name) values(b,'Owner profile QA'),(b2,'Other business QA');
  insert into public.shops(id,name,active) values(s,'Owner QA shop',true),(s2,'Other QA shop',true);
  insert into public.business_shops(business_id,shop_id) values(b,s),(b2,s2);
  insert into public.business_employees(id,business_id,display_name,role,active,pin_lookup_hash,pin_hash)
    values(e,b,'Original Owner','OWNER',true,pin1,verifier),(admin_id,b,'Administrator','ADMIN',true,null,null),(foreign_owner,b2,'Foreign Owner','OWNER',true,pin3,verifier);
  r:=public.read_owner_profiles_v1(e,s);
  if jsonb_array_length(r->'owners')<>1 or r->'owners'->0->>'employeeId'<>e::text or r->'owners'->0->>'loginConfigured'<>'true' then raise exception 'unassigned authentic owner not projected: %',r; end if;
  if r::text like '%'||pin1||'%' or r::text like '%'||verifier||'%' or r::text like '%Foreign Owner%' then raise exception 'owner projection leaked secret/cross-business records'; end if;
  r:=public.read_owner_profiles_v1(admin_id,s); if r->>'code' is distinct from 'owner_access_forbidden' then raise exception 'nonowner read: %',r; end if;
  r:=public.create_owner_profile_v1(admin_id,s,'Escalation',pin2,verifier,'non-owner-add'); if r->>'code' is distinct from 'owner_access_forbidden' then raise exception 'nonowner create: %',r;end if;
  r:=public.create_owner_profile_v1(e,s2,'Other scope',pin2,verifier,'foreign-shop-add'); if r->>'code' is distinct from 'owner_access_forbidden' then raise exception 'foreign create: %',r;end if;
  r:=public.create_owner_profile_v1(e,s,'New Owner',pin2,verifier,'create'); if r->>'ok' is distinct from 'true' then raise exception 'creation: %',r;end if; new_id:=(r->>'employeeId')::uuid;
  if not exists(select 1 from public.business_employees where id=new_id and business_id=b and role='OWNER' and active and pin_lookup_hash=pin2 and pin_hash=verifier) then raise exception 'atomic login creation failed';end if;
  if exists(select 1 from public.employee_worker_links where employee_id=new_id) then raise exception 'owner unexpectedly created Operations worker';end if;
  if not exists(select 1 from public.resolve_admin_authorization_v1(new_id,s,'staff.manage') where authorized and employee_role='OWNER') then raise exception 'new owner not authorized on business shop';end if;
  r:=public.create_owner_profile_v1(e,s,'New Owner',pin2,replace(verifier,repeat('b',64),repeat('c',64)),'create'); if r->>'replayed' is distinct from 'true' or r->>'employeeId'<>new_id::text then raise exception 'idempotency: %',r;end if;
  r:=public.create_owner_profile_v1(e,s,'Different Name',pin2,verifier,'create'); if r->>'code' is distinct from 'workforce_command_conflict' then raise exception 'changed payload replay: %',r;end if;
  select count(*) into n from public.business_employees where business_id=b;
  r:=public.create_owner_profile_v1(e,s,'Duplicate PIN',pin2,verifier,'duplicate-pin'); if r->>'code' is distinct from 'pin_already_in_use' or (select count(*) from public.business_employees where business_id=b)<>n then raise exception 'duplicate partial account: %',r;end if;
  r:=public.remove_owner_profile_v1(e,s,e,1,'self-remove'); if r->>'code' is distinct from 'owner_self_removal_forbidden' then raise exception 'self removal: %',r;end if;
  r:=public.remove_owner_profile_v1(admin_id,s,new_id,1,'non-owner-remove'); if r->>'code' is distinct from 'owner_access_forbidden' then raise exception 'nonowner remove: %',r;end if;
  r:=public.remove_owner_profile_v1(e,s,foreign_owner,1,'foreign-remove'); if r->>'code' is distinct from 'owner_not_found' then raise exception 'foreign remove: %',r;end if;
  r:=public.remove_owner_profile_v1(e,s,new_id,99,'stale-remove'); if r->>'code' is distinct from 'stale_employee' then raise exception 'stale remove: %',r;end if;
  insert into public.admin_sessions(business_id,employee_id,token_hash,csrf_token_hash,expires_at) values(b,new_id,repeat('f',64),repeat('e',64),now()+interval '1 hour') returning id into sid;
  historic:=public.append_admin_audit_event_v1(b,s,new_id,'QA_HISTORIC_ACTION','BUSINESS_EMPLOYEE',new_id::text,null,jsonb_build_object('active',true),null,null,sid,jsonb_build_object('source','workforce'));
  r:=public.remove_owner_profile_v1(e,s,new_id,1,'remove'); if r->>'ok' is distinct from 'true' then raise exception 'removal: %',r;end if;
  if not exists(select 1 from public.business_employees where id=new_id and not active and profile_version=2) or not exists(select 1 from public.admin_sessions where id=sid and revoked_at is not null) then raise exception 'removed login or session still active';end if;
  if not exists(select 1 from public.admin_audit_events where id=historic and actor_employee_id=new_id) then raise exception 'history lost';end if;
  r:=public.remove_owner_profile_v1(e,s,new_id,1,'remove'); if r->>'replayed' is distinct from 'true' then raise exception 'removal retry: %',r;end if;
  r:=public.read_owner_profiles_v1(new_id,s); if r->>'code' is distinct from 'owner_access_forbidden' then raise exception 'removed owner retained API access';end if;
  begin
    update public.business_employees set active=false where id=e;
    raise exception 'last login owner deactivated';
  exception when check_violation then null;end;
  raise notice 'owner profiles: canonical unassigned owner read, scope, atomic create, replay, collision, nonowner/self/foreign/stale denial, history and sessions, last-owner trigger passed';
end $$;
rollback;
