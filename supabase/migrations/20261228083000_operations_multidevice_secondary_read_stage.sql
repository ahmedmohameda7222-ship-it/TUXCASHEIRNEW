-- Private secondary scope only. Candidate hashes never leave the trusted
-- server adapter. Existing device PIN rate limiter reused; no route or grants.
begin;
create function private.tux_ops_presence_pin_candidates_v1(p_auth uuid,p_device uuid,p_day uuid)
returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; rate_key text; allowed_attempt boolean; candidates jsonb;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 if not exists(select 1 from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day and state='OPEN')
 then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 rate_key:=encode(sha256(convert_to('worker-auth:'||p_auth::text||':'||p_device::text||':'||s::text,'UTF8')),'hex');
 select allowed into allowed_attempt from public.claim_tux_worker_pin_bootstrap_attempt(rate_key,8,900);
 if allowed_attempt is distinct from true then raise exception 'TUX_MULTIDEVICE_PIN_RATE_LIMIT';end if;
 -- Fail closed instead of silently omitting potential duplicate PINs.
 if (select count(*) from public.workers where shop_id=s and active)>100
 then raise exception 'TUX_MULTIDEVICE_WORKER_LIMIT';end if;
 select coalesce(jsonb_agg(jsonb_build_object('workerId',id,'pinHash',pin_hash) order by id),'[]') into candidates
 from public.workers where shop_id=s and active;
 return candidates;
end $$;

create function private.tux_ops_presence_pin_login_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_worker uuid,p_credential text,p_presence uuid,p_proof text
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; rate_key text; result jsonb;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 rate_key:=encode(sha256(convert_to('worker-auth:'||p_auth::text||':'||p_device::text||':'||s::text,'UTF8')),'hex');
 -- Caller must be trusted PBKDF2 adapter. The credential digest is checked
 -- under the same authoritative lock by the existing private login method.
 result:=private.tux_ops_presence_login_v1(p_auth,p_device,p_day,p_worker,p_credential,p_presence,p_proof);
 perform public.clear_tux_worker_pin_bootstrap_attempts(rate_key);
 return result;
end $$;

create function private.tux_ops_presence_read_ready_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_order uuid
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; o public.orders%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 select * into o from public.orders where shop_id=p.shop_id and business_day_id=p_day and id=p_order
 and source='ONLINE' and order_type_behavior_snapshot='TAKE_AWAY' for share;
 if o.id is null then raise exception 'TUX_MULTIDEVICE_ORDER_NOT_FOUND';end if;
 return jsonb_build_object('id',o.id,'status',o.status,'revision',o.operational_revision,
 'readyForPickup',o.snapshot_json#>>'{lifecycle,readyForPickupAt}' is not null);
end $$;

revoke all on function private.tux_ops_presence_pin_candidates_v1(uuid,uuid,uuid),
 private.tux_ops_presence_pin_login_v1(uuid,uuid,uuid,uuid,text,uuid,text),
 private.tux_ops_presence_read_ready_v1(uuid,uuid,uuid,uuid,text,uuid)
 from public,anon,authenticated,service_role;
commit;
