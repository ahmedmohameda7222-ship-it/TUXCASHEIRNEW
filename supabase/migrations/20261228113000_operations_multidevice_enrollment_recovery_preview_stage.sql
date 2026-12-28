-- Private, dormant owner-preapproved enrollment and prepared-day recovery preview.
-- No credentials embedded in public installers, grants to runtime roles, automatic
-- activation, attendance changes, close, or existing gateway/trigger modifications.
begin;
create table private.operations_multidevice_installer_grants (
 grant_id uuid primary key,shop_id uuid not null,device_id uuid not null,auth_user_id uuid not null,
 approved_by_auth_user_id uuid not null references auth.users(id),token_digest text not null check(token_digest~'^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null,
 consumed_at timestamptz,binding_id uuid unique,
 foreign key(shop_id,device_id) references public.devices(shop_id,id) on delete restrict,
 check(expires_at>created_at and expires_at<=created_at+interval '24 hours'),
 check((consumed_at is null and binding_id is null) or (consumed_at is not null and binding_id is not null and consumed_at>=created_at and consumed_at<=expires_at))
);
alter table private.operations_multidevice_installer_grants enable row level security;
revoke all on private.operations_multidevice_installer_grants from public,anon,authenticated,service_role;
-- Caller is a future private verified owner provisioning adapter, NOT a client
-- claim or worker PIN. Token is random 32 bytes encoded base64url, hashed server-side.
create function private.tux_ops_prepare_primary_enrollment_v1(p_owner_auth uuid,p_shop uuid,p_device uuid,p_auth uuid,p_grant uuid,p_digest text,p_expires timestamptz) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare g private.operations_multidevice_installer_grants%rowtype;stamp timestamptz:=clock_timestamp();
begin
 if current_setting('transaction_isolation')<>'read committed' or p_grant is null or p_digest is null or p_digest!~'^[0-9a-f]{64}$' or p_expires is null or p_expires<=stamp or p_expires>stamp+interval '24 hours' then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop::text,0));
 perform 1 from public.shop_memberships m join public.shops s on s.id=m.shop_id where m.shop_id=p_shop and m.auth_user_id=p_owner_auth and m.role='OWNER' and m.active and s.active and s.lifecycle_state='ACTIVE' for share of m,s;
 if not found then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_OWNER_REQUIRED';end if;
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id where d.shop_id=p_shop and d.id=p_device and d.auth_user_id=p_auth and d.active and m.active and m.role='OPERATIONS_DEVICE' for share of d,m;
 if not found then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
 select * into g from private.operations_multidevice_installer_grants where grant_id=p_grant for update;
 if g.grant_id is not null then
  if g.shop_id<>p_shop or g.device_id<>p_device or g.auth_user_id<>p_auth or g.approved_by_auth_user_id<>p_owner_auth or g.token_digest<>p_digest or g.expires_at<>p_expires then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_CONFLICT';end if;
 else
  if exists(select 1 from private.operations_multidevice_primary_bindings where shop_id=p_shop) or exists(select 1 from public.business_days where shop_id=p_shop and status='OPEN') or exists(select 1 from private.operations_multidevice_writer_epochs where shop_id=p_shop and retired_at is null) then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_EXISTING_AUTHORITY';end if;
  insert into private.operations_multidevice_installer_grants(grant_id,shop_id,device_id,auth_user_id,approved_by_auth_user_id,token_digest,created_at,expires_at) values(p_grant,p_shop,p_device,p_auth,p_owner_auth,p_digest,stamp,p_expires);
 end if;
 return jsonb_build_object('state','PREAPPROVED','grantId',p_grant,'shopId',p_shop,'deviceId',p_device,'authUserId',p_auth,'expiresAt',p_expires);
end $$;
create function private.tux_ops_claim_primary_enrollment_v1(p_auth uuid,p_device uuid,p_grant uuid,p_token text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;g private.operations_multidevice_installer_grants%rowtype;b private.operations_multidevice_primary_bindings%rowtype;stamp timestamptz;
begin
 if current_setting('transaction_isolation')<>'read committed' or p_grant is null or p_token is null or p_token!~'^[A-Za-z0-9_-]{43}$' then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id join public.shops sh on sh.id=d.shop_id where d.id=p_device and d.shop_id=s and d.auth_user_id=p_auth and d.active and m.role='OPERATIONS_DEVICE' and m.active and sh.active and sh.lifecycle_state='ACTIVE' for share of d,m,sh;
 if not found then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
 select * into g from private.operations_multidevice_installer_grants where grant_id=p_grant and shop_id=s and device_id=p_device and auth_user_id=p_auth for update;
 if g.grant_id is null or g.token_digest is distinct from encode(sha256(convert_to(p_token,'UTF8')),'hex') then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
 select * into b from private.operations_multidevice_primary_bindings where shop_id=s for update;
 if g.consumed_at is not null then
  -- A lost exact response remains replayable; no replacement or new binding.
  if b.binding_id is distinct from g.binding_id or b.device_id is distinct from p_device or b.auth_user_id is distinct from p_auth then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_CONFLICT';end if;
 else
  stamp:=clock_timestamp();
  if stamp>=g.expires_at then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_INVALID';end if;
  perform 1 from public.shop_memberships where shop_id=s and auth_user_id=g.approved_by_auth_user_id and role='OWNER' and active for share;
  if not found then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_OWNER_REQUIRED';end if;
  if b.binding_id is not null or exists(select 1 from public.business_days where shop_id=s and status='OPEN') or exists(select 1 from private.operations_multidevice_writer_epochs where shop_id=s and retired_at is null) then raise exception 'TUX_MULTIDEVICE_ENROLLMENT_EXISTING_AUTHORITY';end if;
  insert into private.operations_multidevice_primary_bindings(shop_id,device_id,auth_user_id,binding_id) values(s,p_device,p_auth,gen_random_uuid()) returning * into b;
  update private.operations_multidevice_installer_grants set consumed_at=stamp,binding_id=b.binding_id where grant_id=p_grant;
 end if;
 return jsonb_build_object('state','BOUND','grantId',g.grant_id,'shopId',s,'deviceId',p_device,'authUserId',p_auth,'bindingId',b.binding_id);
end $$;
-- This is intentionally a READ preview; the actual closure must be a separate
-- exact atomic reconciliation + journal-seal action. Never close automatically,
-- never infer zero cash counted, and never manufacture an attendance end date.
create function private.tux_ops_read_prepared_recovery_v1(p_auth uuid,p_device uuid,p_activation uuid,p_day uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;o private.operations_multidevice_open_intents%rowtype;w private.operations_multidevice_writer_epochs%rowtype;h private.operations_multidevice_open_hydrations%rowtype;a private.operations_multidevice_initial_attendance%rowtype;day public.business_days%rowtype;methods jsonb;result jsonb;genesis text;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into o from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation and business_day_id=p_day for update;
 if o.activation_id is null then raise exception 'TUX_MULTIDEVICE_OPEN_CONFLICT';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select * into day from public.business_days where shop_id=b.shop_id and id=p_day for update;
 select * into w from private.operations_multidevice_writer_epochs where shop_id=b.shop_id and business_day_id=p_day and epoch=o.epoch for update;
 if day.status is distinct from 'OPEN' or w.writer_device_id is distinct from p_device or w.activation_id is distinct from p_activation or day.started_at is distinct from o.started_at or day.started_by_worker_id is distinct from o.worker_id then raise exception 'TUX_MULTIDEVICE_OPEN_CONFLICT';end if;
 result:=jsonb_build_object('shopId',b.shop_id,'businessDayId',p_day,'activationId',p_activation,'writerEpoch',o.epoch,'startedAt',o.started_at);
 -- Even a revoked capability indicates this was not necessarily a never-active day.
 if exists(select 1 from private.operations_multidevice_gateway_capabilities where shop_id=b.shop_id and business_day_id=p_day) then return result||jsonb_build_object('state','ACTIVE_WORKFLOW_REQUIRED');end if;
 if not private.business_day_requires_recovery_v1(o.started_at,clock_timestamp()) then return result||jsonb_build_object('state','CONTINUE_PREPARATION');end if;
 if w.state<>'OPEN' or day.last_allocated_display_order_no<>0 or exists(select 1 from public.orders where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.expenses where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.inventory_movements where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.reconciliations where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from public.cashier_reconciliations where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.direct_purchase_payments where business_day_id=p_day) or exists(select 1 from public.operations_sync_event_receipts where shop_id=b.shop_id and envelope_json->>'businessDayId'=p_day::text) or exists(select 1 from private.operations_multidevice_commands where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_journal_receipts where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_secondary_drafts where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_presence where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_local_pos_receipts where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_local_done_receipts where shop_id=b.shop_id and business_day_id=p_day) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 select * into a from private.operations_multidevice_initial_attendance where shop_id=b.shop_id and business_day_id=p_day;
 if a.worker_session_id is not null then
  if (select count(*) from public.worker_sessions where shop_id=b.shop_id and business_day_id=p_day)<>1 or not exists(select 1 from public.worker_sessions where id=a.worker_session_id and shop_id=b.shop_id and business_day_id=p_day and worker_id=a.worker_id and started_at=a.started_at and ended_at is null) or not exists(select 1 from private.operations_multidevice_attendance where shop_id=b.shop_id and business_day_id=p_day and worker_id=a.worker_id and worker_session_id=a.worker_session_id) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
  return result||jsonb_build_object('state','ATTENDANCE_REVIEW_REQUIRED','workerSessionId',a.worker_session_id,'attendanceStartedAt',a.started_at);
 end if;
 if exists(select 1 from public.worker_sessions where shop_id=b.shop_id and business_day_id=p_day) or exists(select 1 from private.operations_multidevice_attendance where shop_id=b.shop_id and business_day_id=p_day) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 select * into h from private.operations_multidevice_open_hydrations where shop_id=b.shop_id and business_day_id=p_day;
 if h.hydration_id is null then return result||jsonb_build_object('state','HYDRATION_REQUIRED');end if;
 genesis:=private.tux_ops_protocol_journal_digest_v1(b.shop_id,p_day,o.epoch,0);
 if h.genesis_digest is distinct from genesis then raise exception 'TUX_MULTIDEVICE_OPEN_HYDRATION_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||b.shop_id::text,0));
 if not exists(select 1 from private.business_day_opening_reconciliation_authority where shop_id=b.shop_id and business_day_id=p_day and complete) then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 select jsonb_agg(jsonb_build_object('paymentMethodId',m.id,'label',m.display_name,'logicType',m.logic_type,'expectedMinor',0) order by m.id) into methods from private.tux_required_reconciliation_methods_v2(b.shop_id,p_day,null) m;
 if methods is null or (select count(*) from jsonb_array_elements(methods)x where x->>'logicType'='CASH')<>1 then return result||jsonb_build_object('state','BLOCKED_NONEMPTY');end if;
 result:=result||jsonb_build_object('state','PREPARED_EMPTY_RECONCILIATION_REQUIRED','hydrationId',h.hydration_id,'genesisDigest',genesis,'requiredHighwater',0,'methods',methods);
 return result||jsonb_build_object('fingerprint',encode(sha256(convert_to(result::text,'UTF8')),'hex'));
end $$;
revoke all on function private.tux_ops_prepare_primary_enrollment_v1(uuid,uuid,uuid,uuid,uuid,text,timestamptz),private.tux_ops_claim_primary_enrollment_v1(uuid,uuid,uuid,text),private.tux_ops_read_prepared_recovery_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
commit;
