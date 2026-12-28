-- Private PIN relogin after seal: existing attendance only, no new wage interval or authority transfer.
begin;
create or replace function private.tux_ops_presence_login_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_worker uuid,p_credential text,p_presence uuid,p_proof text
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
 a private.operations_multidevice_attendance%rowtype; p private.operations_multidevice_presence%rowtype;
 credential text; session_id uuid; stamp timestamptz;
begin
 if p_presence is null or p_worker is null or p_credential is null or p_credential!~'^[0-9a-f]{64}$'
 or p_proof is null or p_proof!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential
 from public.workers where shop_id=s and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 select * into p from private.operations_multidevice_presence where id=p_presence for update;
 if p.id is not null then
  if p.shop_id<>s or p.business_day_id<>p_day or p.worker_id<>p_worker or p.device_id<>p_device
  or p.credential_digest is distinct from p_credential or p.proof_digest is distinct from p_proof
  then raise exception 'TUX_MULTIDEVICE_PRESENCE_CONFLICT';end if;
  if p.revoked_at is not null or p.expires_at<=clock_timestamp()
  or not exists(select 1 from public.worker_sessions where id=p.worker_session_id and ended_at is null)
  then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
  return jsonb_build_object('presenceId',p.id,'workerSessionId',p.worker_session_id,'expiresAt',p.expires_at);
 end if;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day for update;
 if w.epoch is null then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 select * into a from private.operations_multidevice_attendance
 where shop_id=s and business_day_id=p_day and worker_id=p_worker for update;
 if a.worker_session_id is null then
  -- Journal seal is irreversible and cannot admit a new wage session.
  if w.state<>'OPEN' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=p_worker and ended_at is null)
  then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_RECOVERY_REQUIRED';end if;
  session_id:=gen_random_uuid(); stamp:=clock_timestamp();
  insert into public.worker_sessions(id,shop_id,business_day_id,worker_id,device_id,started_at)
  values(session_id,s,p_day,p_worker,p_device,stamp);
  insert into private.operations_multidevice_attendance(shop_id,business_day_id,worker_id,worker_session_id)
  values(s,p_day,p_worker,session_id);
 else
  session_id:=a.worker_session_id;
  perform 1 from public.worker_sessions where id=session_id and shop_id=s and business_day_id=p_day and worker_id=p_worker and ended_at is null for update;
  if not found or exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=p_worker and ended_at is null and id<>session_id)
  then raise exception 'TUX_MULTIDEVICE_ATTENDANCE_RECOVERY_REQUIRED';end if;
 end if;
 stamp:=clock_timestamp();
 insert into private.operations_multidevice_presence(id,shop_id,business_day_id,device_id,worker_id,worker_session_id,credential_digest,proof_digest,created_at,expires_at)
 values(p_presence,s,p_day,p_device,p_worker,session_id,p_credential,p_proof,stamp,stamp+interval '15 minutes') returning * into p;
 return jsonb_build_object('presenceId',p.id,'workerSessionId',p.worker_session_id,'expiresAt',p.expires_at);
end $$;

create or replace function private.tux_ops_presence_pin_candidates_v1(p_auth uuid,p_device uuid,p_day uuid)
returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; rate_key text; allowed_attempt boolean; candidates jsonb; writer_state text;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select state into writer_state from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day;
 if writer_state is null then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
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

commit;
