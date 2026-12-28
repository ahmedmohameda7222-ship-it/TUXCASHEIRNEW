-- Private stage only: no grants, activation, edge routes or V1 mutation changes.
-- PIN verification and proof SHA256 generation belong to the trusted future
-- Edge adapter; never accept the worker id/fingerprint directly from a client.
begin;
alter table private.operations_multidevice_presence
 add column credential_digest text check(credential_digest~'^[0-9a-f]{64}$'),
 add column proof_digest text check(proof_digest~'^[0-9a-f]{64}$'),
 add constraint operations_multidevice_presence_proof_pair
 check((credential_digest is null)=(proof_digest is null));

-- Reject rather than adopt ambiguous prior attendance. The future atomic
-- writer-open adapter must establish this mapping while opening the day.
create table private.operations_multidevice_attendance (
 shop_id uuid not null,
 business_day_id uuid not null,
 worker_id uuid not null,
 worker_session_id uuid not null unique,
 primary key(shop_id,business_day_id,worker_id),
 foreign key(shop_id,business_day_id) references public.business_days(shop_id,id) on delete restrict,
 foreign key(shop_id,worker_id) references public.workers(shop_id,id) on delete restrict,
 foreign key(shop_id,worker_session_id) references public.worker_sessions(shop_id,id) on delete restrict
);
alter table private.operations_multidevice_attendance enable row level security;
revoke all on private.operations_multidevice_attendance from public,anon,authenticated,service_role;

create function private.tux_ops_presence_login_v1(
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
 if w.epoch is null or w.state<>'OPEN' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
 select * into a from private.operations_multidevice_attendance
 where shop_id=s and business_day_id=p_day and worker_id=p_worker for update;
 if a.worker_session_id is null then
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

create function private.tux_ops_presence_verify_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text)
returns private.operations_multidevice_presence language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; p private.operations_multidevice_presence%rowtype;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 p:=private.tux_ops_protocol_presence_v1(s,p_device,p_day,p_presence);
 if p_proof is null or p_proof!~'^[0-9a-f]{64}$' or p.proof_digest is distinct from p_proof
 or p.credential_digest is null
 or not exists(select 1 from public.workers where id=p.worker_id and shop_id=s and active
 and encode(sha256(convert_to(pin_hash,'UTF8')),'hex')=p.credential_digest)
 or not exists(select 1 from private.operations_multidevice_attendance where shop_id=s and business_day_id=p_day and worker_id=p.worker_id and worker_session_id=p.worker_session_id)
 then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
 return p;
end $$;

create function private.tux_ops_presence_heartbeat_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text)
returns timestamptz language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; result timestamptz;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 update private.operations_multidevice_presence set expires_at=clock_timestamp()+interval '15 minutes' where id=p.id returning expires_at into result;
 return result;
end $$;

-- Transport disconnect is deliberately distinct from End Shift. A heartbeat
-- timeout or disconnect cannot close payroll or establish writer durability.
create function private.tux_ops_presence_disconnect_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text)
returns text language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; p private.operations_multidevice_presence%rowtype;
begin
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select * into p from private.operations_multidevice_presence where id=p_presence and shop_id=s and device_id=p_device and business_day_id=p_day for update;
 if p.id is null or p.proof_digest is null or p.proof_digest is distinct from p_proof then raise exception 'TUX_MULTIDEVICE_PRESENCE_INVALID';end if;
 update private.operations_multidevice_presence set revoked_at=coalesce(revoked_at,clock_timestamp()) where id=p.id;
 return 'DISCONNECTED';
end $$;

-- First typed admission adapter: exact Ready command fields only. Actual
-- writer actor/revision/order validation and receipt atomicity remain gates.
create function private.tux_ops_presence_enqueue_ready_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_command uuid,p_order uuid,p_revision bigint
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 if p_order is null or p_revision is null or p_revision<0 or p_revision>9007199254740991
 then raise exception 'TUX_MULTIDEVICE_COMMAND_INVALID';end if;
 return private.tux_ops_protocol_enqueue_v1(p_auth,p_device,p_day,p_presence,p_command,'READY_FOR_PICKUP',jsonb_build_object('orderId',p_order),p_revision,null);
end $$;

create function private.tux_ops_presence_command_status_v1(
 p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_command uuid
) returns jsonb language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype; c private.operations_multidevice_commands%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 select * into c from private.operations_multidevice_commands where shop_id=p.shop_id and business_day_id=p_day
 and command_id=p_command and requester_device_id=p_device and requester_worker_id=p.worker_id for share;
 if c.command_id is null then raise exception 'TUX_MULTIDEVICE_COMMAND_NOT_FOUND';end if;
 return private.tux_ops_protocol_command_summary_v1(c);
end $$;

revoke all on function private.tux_ops_presence_login_v1(uuid,uuid,uuid,uuid,text,uuid,text),
 private.tux_ops_presence_verify_v1(uuid,uuid,uuid,uuid,text),
 private.tux_ops_presence_heartbeat_v1(uuid,uuid,uuid,uuid,text),
 private.tux_ops_presence_disconnect_v1(uuid,uuid,uuid,uuid,text),
 private.tux_ops_presence_enqueue_ready_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,bigint),
 private.tux_ops_presence_command_status_v1(uuid,uuid,uuid,uuid,text,uuid)
 from public,anon,authenticated,service_role;
commit;
