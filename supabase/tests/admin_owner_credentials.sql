-- Disposable test only. Exercise the real credential RPCs, including old staged commands.
begin;
do $$
declare
  b uuid:=gen_random_uuid(); b2 uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid();
  e uuid:=gen_random_uuid(); peer uuid:=gen_random_uuid(); staff uuid:=gen_random_uuid(); foreign_owner uuid:=gen_random_uuid();
  own_session uuid; second_session uuid; peer_session uuid; legacy_ref uuid; worker_ref uuid; worker_id uuid:=gen_random_uuid();
  pin1 text:=repeat('1',64); pin2 text:=repeat('2',64); pin3 text:=repeat('3',64); pin4 text:=repeat('4',64); pin5 text:=repeat('5',64);
  verifier text:='pbkdf2-sha256$210000$'||repeat('a',32)||'$'||repeat('b',64);
  new_verifier text:='pbkdf2-sha256$210000$'||repeat('c',32)||'$'||repeat('d',64);
  r jsonb;
begin
  insert into public.businesses(id,name) values(b,'Credential QA'),(b2,'Other QA');
  insert into public.shops(id,name,active) values(s,'Credential QA shop',true),(s2,'Other QA shop',true);
  insert into public.business_shops(business_id,shop_id) values(b,s),(b2,s2);
  insert into public.business_employees(id,business_id,display_name,role,active,pin_lookup_hash,pin_hash)
    values(e,b,'Original Owner','OWNER',true,pin1,verifier),(peer,b,'Peer Owner','OWNER',true,pin2,verifier),(staff,b,'Employee','STAFF',true,pin3,verifier),(foreign_owner,b2,'Foreign Owner','OWNER',true,pin4,verifier);
  insert into public.employee_shop_assignments(business_id,employee_id,shop_id) values(b,peer,s),(b,staff,s);
  insert into public.admin_sessions(business_id,employee_id,token_hash,csrf_token_hash,expires_at,credential_version)
    values(b,e,repeat('a',64),repeat('c',64),now()+interval '1 hour',1) returning id into own_session;
  insert into public.admin_sessions(business_id,employee_id,token_hash,csrf_token_hash,expires_at,credential_version)
    values(b,e,repeat('b',64),repeat('c',64),now()+interval '1 hour',1) returning id into second_session;
  insert into public.admin_sessions(business_id,employee_id,token_hash,csrf_token_hash,expires_at,credential_version)
    values(b,peer,repeat('c',64),repeat('c',64),now()+interval '1 hour',1) returning id into peer_session;
  r:=public.load_tux_admin_session_context_v1(repeat('a',64));
  if r #>> '{session,id}' is distinct from own_session::text or r #>> '{employee,id}' is distinct from e::text or jsonb_array_length(r->'scope')<>1 or r->'scope'->0->>'shop_id' is distinct from s::text or r->'session' ? 'token_hash' then raise exception 'Owner atomic session projection %',r;end if;
  if public.load_tux_admin_session_context_v1(repeat('9',64)) is not null then raise exception 'unknown token returned data';end if;
  if has_function_privilege('authenticated','public.load_tux_admin_session_context_v1(text)','execute') or has_function_privilege('anon','public.load_tux_admin_session_context_v1(text)','execute') then raise exception 'session projection exposed to direct clients';end if;
  insert into public.admin_sessions(business_id,employee_id,token_hash,csrf_token_hash,expires_at,credential_version)
    values(b,staff,repeat('d',64),repeat('c',64),now()+interval '1 hour',1);
  r:=public.load_tux_admin_session_context_v1(repeat('d',64));
  if r #>> '{employee,role}' is distinct from 'STAFF' or jsonb_array_length(r->'scope')<>0 then raise exception 'staff session projected owner scope %',r;end if;
  r:=public.change_own_owner_pin_v1(peer,own_session,1,verifier,pin5,new_verifier); if r->>'code' is distinct from 'session_required' then raise exception 'peer takeover: %',r; end if;
  r:=public.change_own_owner_pin_v1(e,own_session,1,new_verifier,pin5,new_verifier); if r->>'code' is distinct from 'stale_credential' then raise exception 'current verifier CAS: %',r; end if;
  r:=public.change_own_owner_pin_v1(e,own_session,1,verifier,pin2,new_verifier); if r->>'code' is distinct from 'pin_already_in_use' then raise exception 'peer collision: %',r; end if;
  r:=public.change_own_owner_pin_v1(e,own_session,1,verifier,pin4,new_verifier); if r->>'code' is distinct from 'pin_already_in_use' then raise exception 'global owner collision: %',r; end if;
  r:=public.change_own_owner_pin_v1(e,own_session,1,verifier,pin1,new_verifier); if r->>'code' is distinct from 'pin_unchanged' then raise exception 'unchanged PIN: %',r; end if;
  r:=public.change_own_owner_pin_v1(e,own_session,1,verifier,pin5,new_verifier); if r->>'ok' is distinct from 'true' then raise exception 'own PIN rotation: %',r; end if;
  if not exists(select 1 from public.business_employees where id=e and pin_hash=new_verifier and pin_lookup_hash=pin5 and credential_version=2) then raise exception 'credential not rotated atomically';end if;
  if exists(select 1 from public.admin_sessions where id in (own_session,second_session) and revoked_at is null) or not exists(select 1 from public.admin_sessions where id=peer_session and revoked_at is null) then raise exception 'session revocation scope invalid';end if;
  r:=public.load_tux_admin_session_context_v1(repeat('a',64));
  if r #>> '{session,revoked_at}' is null or r #>> '{employee,credential_version}' is distinct from '2' or jsonb_array_length(r->'scope')<>0 then raise exception 'revoked session stale projection %',r;end if;
  r:=public.load_tux_admin_session_context_v1(repeat('c',64));
  if jsonb_array_length(r->'scope')<>1 or r->'scope'->0->>'shop_id' is distinct from s::text then raise exception 'peer session lost scope %',r;end if;
  if not exists(select 1 from public.business_employees where id=peer and pin_hash=verifier and pin_lookup_hash=pin2 and credential_version=1) then raise exception 'peer credential modified';end if;
  r:=public.change_own_owner_pin_v1(e,own_session,1,verifier,pin1,verifier); if r->>'code' is distinct from 'session_required' then raise exception 'revoked session accepted: %',r; end if;
  r:=public.stage_employee_pin_change_v1(e,peer,array[s],new_verifier,pin1,1,repeat('a',64),now()+interval '5 minute',gen_random_uuid()); if r->>'code' is distinct from 'owner_pin_change_forbidden' then raise exception 'peer reset stage accepted: %',r; end if;
  insert into private.admin_employee_pin_change_commands(command_id,business_id,employee_id,target_shop_ids,pin_verifier_hash,pin_lookup_hash,expected_credential_version,worker_state_fingerprint,staged_by_employee_id,expires_at)
    values(gen_random_uuid(),b,peer,array[s],new_verifier,pin1,1,repeat('a',64),e,now()+interval '5 minute') returning command_ref into legacy_ref;
  r:=public.apply_employee_pin_change_v1(e,legacy_ref);if r->>'code' is distinct from 'owner_pin_change_forbidden' then raise exception 'staged peer reset accepted: %',r; end if;
  r:=public.set_employee_role_v1(e,peer,s,1,'STAFF','demotion'); if r->>'code' is distinct from 'owner_role_change_forbidden' then raise exception 'owner demotion accepted: %',r; end if;
  r:=public.set_employee_role_v1(e,staff,s,1,'OWNER','promotion'); if r->>'code' is distinct from 'owner_role_change_forbidden' then raise exception 'generic owner promotion accepted: %',r; end if;
  insert into public.workers(id,shop_id,display_name,pin_hash,pin_lookup_hash,active) values(worker_id,s,'QA worker',verifier,pin3,true);
  insert into public.employee_worker_links(business_id,employee_id,shop_id,worker_id,linked_by_employee_id,link_command_id) values(b,staff,s,worker_id,e,'worker-credential-qa');
  r:=public.stage_employee_pin_change_v1(e,staff,array[s],new_verifier,pin1,1,private.workforce_worker_state_fingerprint_v1(staff,array[s]),now()+interval '5 minute',gen_random_uuid());
  if r->>'ok' is distinct from 'true' then raise exception 'valid employee reset stage failed: %',r; end if; worker_ref:=(r->>'commandRef')::uuid;
  r:=public.apply_employee_pin_change_v1(e,worker_ref); if r->>'ok' is distinct from 'true' then raise exception 'valid employee reset failed: %',r; end if;
  if not exists(select 1 from public.workers where id=worker_id and credential_version=2 and pin_lookup_hash=pin1 and pin_hash=new_verifier) or not exists(select 1 from public.business_employees where id=staff and credential_version=2 and pin_lookup_hash=pin1 and pin_hash=new_verifier) then raise exception 'employee or linked worker credential stale'; end if;
  r:=public.apply_employee_pin_change_v1(e,worker_ref); if r->>'replayed' is distinct from 'true' then raise exception 'employee reset retry failed: %',r; end if;
  if has_function_privilege('authenticated','public.change_own_owner_pin_v1(uuid,uuid,bigint,text,text,text)','execute') or has_function_privilege('anon','public.change_own_owner_pin_v1(uuid,uuid,bigint,text,text,text)','execute') then raise exception 'credential RPC accessible to direct clients'; end if;
  raise notice 'owner credential rotation, peer rejection, global uniqueness, stale CAS, revoked session, employee reset and role boundaries passed';
end $$;
rollback;
