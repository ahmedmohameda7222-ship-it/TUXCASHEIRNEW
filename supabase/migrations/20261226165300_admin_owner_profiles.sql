-- Owner login management uses canonical business_employees, not a second user table.
-- No credentials, account IDs, or historical references are deleted by removal.
create or replace function public.read_owner_profiles_v1(p_actor_employee_id uuid,p_shop_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_business_id uuid;
begin
  select e.business_id into v_business_id from public.business_employees e
  join public.business_shops bs on bs.business_id=e.business_id and bs.shop_id=p_shop_id
  where e.id=p_actor_employee_id and e.active and e.role='OWNER';
  if not found then return jsonb_build_object('ok',false,'code','owner_access_forbidden'); end if;
  return jsonb_build_object('ok',true,'owners',coalesce((select jsonb_agg(jsonb_build_object(
    'employeeId',e.id,'displayName',e.display_name,'active',e.active,
    'loginConfigured',e.pin_hash is not null and e.pin_lookup_hash is not null,
    'profileVersion',e.profile_version
  ) order by e.active desc,e.display_name,e.id) from public.business_employees e
  where e.business_id=v_business_id and e.role='OWNER'),'[]'::jsonb));
end $$;
revoke all on function public.read_owner_profiles_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_owner_profiles_v1(uuid,uuid) to service_role;

create or replace function public.create_owner_profile_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_display_name text,p_pin_lookup_hash text,p_pin_hash text,p_command_id text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_business_id uuid; v_new_owner uuid; v_fingerprint text; v_replay jsonb; v_result jsonb; v_constraint text;
begin
  if nullif(btrim(p_display_name),'') is null or length(btrim(p_display_name))>160 or
     p_pin_lookup_hash is null or p_pin_lookup_hash !~ '^[0-9a-f]{64}$' or
     p_pin_hash is null or p_pin_hash !~ '^pbkdf2-sha256\$[0-9]+\$[0-9a-f]{32}\$[0-9a-f]{64}$' or
     nullif(btrim(p_command_id),'') is null then
    return jsonb_build_object('ok',false,'code','invalid_owner_profile');
  end if;
  select e.business_id into v_business_id from public.business_employees e
  join public.business_shops bs on bs.business_id=e.business_id and bs.shop_id=p_shop_id
  where e.id=p_actor_employee_id and e.active and e.role='OWNER';
  if not found then return jsonb_build_object('ok',false,'code','owner_access_forbidden'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_business_id::text||':owner-invariant',0));
  if not exists(select 1 from public.business_employees e where e.id=p_actor_employee_id and e.business_id=v_business_id and e.role='OWNER' and e.active)
    then return jsonb_build_object('ok',false,'code','owner_access_forbidden'); end if;
  -- The deterministic keyed lookup, not the randomized verifier, binds retries.
  v_fingerprint:=private.workforce_fingerprint_v1(jsonb_build_object('actor',p_actor_employee_id,'shopId',p_shop_id,'displayName',btrim(p_display_name),'pinLookup',p_pin_lookup_hash));
  perform pg_advisory_xact_lock(hashtextextended(v_business_id::text||':workforce:'||p_command_id,0));
  v_replay:=private.workforce_command_replay_v1(v_business_id,p_command_id,'CREATE_OWNER_PROFILE',v_fingerprint);
  if v_replay is not null then return v_replay; end if;
  begin
    insert into public.business_employees(business_id,display_name,role,pin_lookup_hash,pin_hash,active)
    values(v_business_id,btrim(p_display_name),'OWNER',p_pin_lookup_hash,p_pin_hash,true) returning id into v_new_owner;
  exception when unique_violation then
    get stacked diagnostics v_constraint=constraint_name;
    if v_constraint='business_employees_active_pin_lookup_uq' then
      return jsonb_build_object('ok',false,'code','pin_already_in_use');
    end if;
    raise;
  end;
  -- Owner scope is business-wide, already derived from business_shops at login.
  -- No Operations worker, assignment, shift or payroll record is created.
  v_result:=jsonb_build_object('ok',true,'employeeId',v_new_owner);
  perform private.store_workforce_command_receipt_v1(v_business_id,p_command_id,'CREATE_OWNER_PROFILE',v_fingerprint,v_result);
  perform public.append_admin_audit_event_v1(v_business_id,p_shop_id,p_actor_employee_id,'OWNER_PROFILE_CREATED','BUSINESS_EMPLOYEE',v_new_owner::text,null,jsonb_build_object('role','OWNER','active',true),null,null,null,jsonb_build_object('source','workforce'));
  return v_result;
end $$;
revoke all on function public.create_owner_profile_v1(uuid,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.create_owner_profile_v1(uuid,uuid,text,text,text,text) to service_role;

create or replace function public.remove_owner_profile_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_employee_id uuid,p_expected_profile_version bigint,p_command_id text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_business_id uuid; v_target public.business_employees%rowtype; v_fingerprint text; v_replay jsonb; v_result jsonb;
begin
  if p_expected_profile_version is null or p_expected_profile_version<=0 or nullif(btrim(p_command_id),'') is null then
    return jsonb_build_object('ok',false,'code','invalid_owner_profile'); end if;
  select e.business_id into v_business_id from public.business_employees e
  join public.business_shops bs on bs.business_id=e.business_id and bs.shop_id=p_shop_id
  where e.id=p_actor_employee_id and e.active and e.role='OWNER';
  if not found then return jsonb_build_object('ok',false,'code','owner_access_forbidden'); end if;
  if p_actor_employee_id=p_employee_id then return jsonb_build_object('ok',false,'code','owner_self_removal_forbidden'); end if;
  select * into v_target from public.business_employees e where e.id=p_employee_id and e.business_id=v_business_id and e.role='OWNER' for update;
  if not found then return jsonb_build_object('ok',false,'code','owner_not_found'); end if;
  -- Match the existing workforce last-owner lock, including concurrent role changes.
  perform pg_advisory_xact_lock(hashtextextended(v_business_id::text||':owner-invariant',0));
  if not exists(select 1 from public.business_employees e where e.id=p_actor_employee_id and e.business_id=v_business_id and e.role='OWNER' and e.active)
    then return jsonb_build_object('ok',false,'code','owner_access_forbidden'); end if;
  v_fingerprint:=private.workforce_fingerprint_v1(jsonb_build_object('actor',p_actor_employee_id,'employeeId',p_employee_id,'expectedVersion',p_expected_profile_version));
  perform pg_advisory_xact_lock(hashtextextended(v_business_id::text||':workforce:'||p_command_id,0));
  v_replay:=private.workforce_command_replay_v1(v_business_id,p_command_id,'REMOVE_OWNER_PROFILE',v_fingerprint);
  if v_replay is not null then return v_replay; end if;
  if v_target.profile_version<>p_expected_profile_version then return jsonb_build_object('ok',false,'code','stale_employee'); end if;
  if not v_target.active then return jsonb_build_object('ok',false,'code','owner_already_removed'); end if;
  if not exists(select 1 from public.business_employees e where e.business_id=v_business_id and e.id<>p_employee_id and e.active and e.role='OWNER' and e.pin_hash is not null and e.pin_lookup_hash is not null)
    then return jsonb_build_object('ok',false,'code','last_owner_required'); end if;
  perform public.append_admin_audit_event_v1(v_business_id,p_shop_id,p_actor_employee_id,'OWNER_PROFILE_REMOVED','BUSINESS_EMPLOYEE',p_employee_id::text,jsonb_build_object('active',true),jsonb_build_object('active',false),null,null,null,jsonb_build_object('source','workforce'));
  update public.business_employees set active=false,profile_version=profile_version+1,credential_version=credential_version+1,updated_at=now()
    where id=p_employee_id and business_id=v_business_id;
  update public.admin_sessions set revoked_at=now(),last_seen_at=now()
    where business_id=v_business_id and employee_id=p_employee_id and revoked_at is null;
  -- Preserve all linked history; disable future linked worker access just as workforce suspension does.
  update public.workers w set active=false,updated_at=now() from public.employee_worker_links l
    where l.business_id=v_business_id and l.employee_id=p_employee_id and l.worker_id=w.id and l.active and w.active;
  v_result:=jsonb_build_object('ok',true,'employeeId',p_employee_id);
  perform private.store_workforce_command_receipt_v1(v_business_id,p_command_id,'REMOVE_OWNER_PROFILE',v_fingerprint,v_result);
  return v_result;
end $$;
revoke all on function public.remove_owner_profile_v1(uuid,uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function public.remove_owner_profile_v1(uuid,uuid,uuid,bigint,text) to service_role;

-- Protect the last login-capable owner even if older employee role/suspend RPCs are used.
-- Existing owner rows without configured login credentials are left unchanged.
create or replace function private.guard_last_login_owner_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
  if old.active and old.role='OWNER' and old.pin_hash is not null and old.pin_lookup_hash is not null
    and (not new.active or new.role<>'OWNER' or new.pin_hash is null or new.pin_lookup_hash is null or new.business_id<>old.business_id) then
    perform pg_advisory_xact_lock(hashtextextended(old.business_id::text||':owner-invariant',0));
    if not exists(select 1 from public.business_employees e where e.business_id=old.business_id and e.id<>old.id and e.active and e.role='OWNER' and e.pin_hash is not null and e.pin_lookup_hash is not null)
      then raise exception 'last_owner_required' using errcode='23514'; end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_last_login_owner_v1() from public,anon,authenticated,service_role;
drop trigger if exists guard_last_login_owner on public.business_employees;
create trigger guard_last_login_owner before update of active,role,pin_hash,pin_lookup_hash,business_id on public.business_employees
for each row execute function private.guard_last_login_owner_v1();
