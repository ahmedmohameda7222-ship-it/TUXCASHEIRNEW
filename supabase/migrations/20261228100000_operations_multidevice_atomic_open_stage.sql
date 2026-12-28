-- Server-only prepared opening. No worker enrollment UI, no activation,
-- no adoption of historical days, no claim of trusted Windows from a label.
begin;
create table private.operations_multidevice_primary_bindings (
 shop_id uuid primary key references public.shops(id),device_id uuid not null unique,auth_user_id uuid not null,
 binding_id uuid not null unique,created_at timestamptz not null default clock_timestamp(),
 foreign key(shop_id,device_id) references public.devices(shop_id,id) on delete restrict
);
alter table private.operations_multidevice_primary_bindings enable row level security;
revoke all on private.operations_multidevice_primary_bindings from public,anon,authenticated,service_role;
create table private.operations_multidevice_open_intents (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,activation_id uuid not null unique,
 binding_id uuid not null,device_id uuid not null,worker_id uuid not null,credential_digest text not null check(credential_digest~'^[0-9a-f]{64}$'),
 configuration_version integer not null check(configuration_version>0),started_at timestamptz not null,
 primary key(shop_id,business_day_id),unique(shop_id,business_day_id,epoch),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(shop_id,configuration_version) references public.operations_configuration_snapshots(shop_id,version) on delete restrict
);
alter table private.operations_multidevice_open_intents enable row level security;
revoke all on private.operations_multidevice_open_intents from public,anon,authenticated,service_role;
create table private.operations_multidevice_open_hydrations (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,activation_id uuid not null unique,
 hydration_id uuid not null unique,genesis_digest text not null check(genesis_digest~'^[0-9a-f]{64}$'),recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_open_intents(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_open_hydrations enable row level security;
revoke all on private.operations_multidevice_open_hydrations from public,anon,authenticated,service_role;

create function private.tux_ops_require_primary_binding_v1(p_auth uuid,p_device uuid) returns private.operations_multidevice_primary_bindings
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;b private.operations_multidevice_primary_bindings%rowtype;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'TUX_MULTIDEVICE_UNSUPPORTED_ISOLATION';end if;
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 select binding.* into b from private.operations_multidevice_primary_bindings binding join public.devices d on d.id=binding.device_id and d.shop_id=binding.shop_id and d.auth_user_id=binding.auth_user_id join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id join public.shops sh on sh.id=d.shop_id where binding.shop_id=s and binding.device_id=p_device and binding.auth_user_id=p_auth and d.active and m.active and m.role='OPERATIONS_DEVICE' and sh.active and sh.lifecycle_state='ACTIVE' for share of binding,d,m,sh;
 if b.binding_id is null then raise exception 'TUX_MULTIDEVICE_PRIMARY_BINDING_REQUIRED';end if;
 return b;
end $$;

create function private.tux_ops_prepare_primary_open_v1(p_auth uuid,p_device uuid,p_worker uuid,p_credential text,p_activation uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;day public.business_days%rowtype;config int;stamp timestamptz;e bigint;credential text;
begin
 if p_activation is null or p_worker is null or p_credential is null or p_credential!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_OPEN_INVALID';end if;
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select encode(sha256(convert_to(pin_hash,'UTF8')),'hex') into credential from public.workers where shop_id=b.shop_id and id=p_worker and active for share;
 if credential is distinct from p_credential then raise exception 'TUX_MULTIDEVICE_CREDENTIAL_CHANGED';end if;
 select * into r from private.operations_multidevice_open_intents where activation_id=p_activation for update;
 if r.activation_id is not null then
  if r.shop_id<>b.shop_id or r.device_id<>p_device or r.binding_id<>b.binding_id or r.worker_id<>p_worker or r.credential_digest<>p_credential then raise exception 'TUX_MULTIDEVICE_OPEN_CONFLICT';end if;
  select * into day from public.business_days where shop_id=b.shop_id and id=r.business_day_id for update;
  if day.status<>'OPEN' or day.started_at<>r.started_at or day.started_by_worker_id<>r.worker_id then raise exception 'TUX_MULTIDEVICE_OPEN_RECOVERY_REQUIRED';end if;
 else
  select * into day from public.business_days where shop_id=b.shop_id and status='OPEN' for update;
  if day.id is not null then return jsonb_build_object('state','RECOVERY_REQUIRED','businessDayId',day.id,'requiresPreviousDayClose',private.business_day_requires_recovery_v1(day.started_at,clock_timestamp()));end if;
  if exists(select 1 from private.operations_multidevice_writer_epochs where shop_id=b.shop_id and retired_at is null) then raise exception 'TUX_MULTIDEVICE_OPEN_RECOVERY_REQUIRED';end if;
  perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||b.shop_id::text,0));
  select max(version) into config from public.operations_configuration_snapshots where shop_id=b.shop_id;
  if config is null then raise exception 'TUX_MULTIDEVICE_OPEN_CONFIGURATION_REQUIRED';end if;
  stamp:=clock_timestamp();
  insert into public.business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no) values(gen_random_uuid(),b.shop_id,'OPEN',stamp,p_worker,0) returning * into day;
  if not exists(select 1 from private.business_day_opening_reconciliation_authority where business_day_id=day.id and shop_id=b.shop_id and configuration_version=config and complete) then raise exception 'TUX_MULTIDEVICE_OPEN_CONFIGURATION_REQUIRED';end if;
  e:=(private.tux_ops_protocol_claim_writer_v1(p_auth,p_device,day.id,p_activation)->>'epoch')::bigint;
  insert into private.operations_multidevice_open_intents(shop_id,business_day_id,epoch,activation_id,binding_id,device_id,worker_id,credential_digest,configuration_version,started_at) values(b.shop_id,day.id,e,p_activation,b.binding_id,p_device,p_worker,p_credential,config,stamp) returning * into r;
 end if;
 -- A preparation is not an active Operations session. No capability row and no
 -- attendance is created. Canonical configuration alone is not stock hydration.
 return jsonb_build_object('state','SERVER_PREPARED','shopId',r.shop_id,'businessDayId',r.business_day_id,'writerDeviceId',r.device_id,'writerEpoch',r.epoch,'activationId',r.activation_id,'workerId',r.worker_id,'configurationVersion',r.configuration_version,'startedAt',r.started_at,'serverNow',clock_timestamp(),'requiresPreviousDayClose',private.business_day_requires_recovery_v1(r.started_at,clock_timestamp()));
end $$;
create function private.tux_ops_ack_primary_hydration_v1(p_auth uuid,p_device uuid,p_activation uuid,p_hydration uuid,p_genesis text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;r private.operations_multidevice_open_intents%rowtype;h private.operations_multidevice_open_hydrations%rowtype;
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 select * into r from private.operations_multidevice_open_intents where shop_id=b.shop_id and device_id=p_device and binding_id=b.binding_id and activation_id=p_activation for update;
 if r.activation_id is null or p_hydration is null or p_genesis is null or p_genesis!~'^[0-9a-f]{64}$' then raise exception 'TUX_MULTIDEVICE_OPEN_HYDRATION_INVALID';end if;
 perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,r.business_day_id);perform private.tux_ops_protocol_writer_v1(b.shop_id,p_device,r.business_day_id,r.epoch);
 if private.tux_ops_protocol_journal_digest_v1(r.shop_id,r.business_day_id,r.epoch,0) is distinct from p_genesis then raise exception 'TUX_MULTIDEVICE_OPEN_HYDRATION_INVALID';end if;
 select * into h from private.operations_multidevice_open_hydrations where shop_id=r.shop_id and business_day_id=r.business_day_id;
 if h.hydration_id is not null then
  if h.hydration_id<>p_hydration or h.genesis_digest<>p_genesis then raise exception 'TUX_MULTIDEVICE_OPEN_HYDRATION_CONFLICT';end if;
 else insert into private.operations_multidevice_open_hydrations(shop_id,business_day_id,epoch,activation_id,hydration_id,genesis_digest) values(r.shop_id,r.business_day_id,r.epoch,r.activation_id,p_hydration,p_genesis);end if;
 return jsonb_build_object('state','LOCAL_HYDRATION_RECORDED','businessDayId',r.business_day_id,'activationId',r.activation_id,'hydrationId',p_hydration,'genesisDigest',p_genesis);
end $$;
-- While a prepared day awaits complete baseline/attendance implementation,
-- no legacy economic or worker writes may enter it, including direct purchase.
create function private.tux_ops_prepared_day_write_fence_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare olds uuid;news uuid;
begin
 if tg_op<>'INSERT' then olds:=(to_jsonb(old)->>tg_argv[0])::uuid;end if;
 if tg_op<>'DELETE' then news:=(to_jsonb(new)->>tg_argv[0])::uuid;end if;
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id in (olds,news)) then raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';end if;
 if tg_op='DELETE' then return old;else return new;end if;
end $$;
create trigger tux_prepared_business_day_fence before update or delete on public.business_days for each row execute function private.tux_ops_prepared_day_write_fence_v1('id');
create trigger tux_prepared_orders_fence before insert or update or delete on public.orders for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create trigger tux_prepared_attendance_fence before insert or update or delete on public.worker_sessions for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create trigger tux_prepared_expenses_fence before insert or update or delete on public.expenses for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create trigger tux_prepared_stock_fence before insert or update or delete on public.inventory_movements for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create trigger tux_prepared_reconciliation_fence before insert or update or delete on public.reconciliations for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create trigger tux_prepared_cashier_reconciliation_fence before insert or update or delete on public.cashier_reconciliations for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create trigger tux_prepared_purchase_payment_fence before insert or update or delete on private.direct_purchase_payments for each row execute function private.tux_ops_prepared_day_write_fence_v1('business_day_id');
create function private.tux_ops_prepared_receipt_fence_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if exists(select 1 from private.operations_multidevice_open_intents where business_day_id=(new.envelope_json->>'businessDayId')::uuid) then raise exception 'TUX_MULTIDEVICE_PREPARED_DAY_FENCED';end if;return new;
end $$;
create trigger tux_prepared_receipt_fence before insert on public.operations_sync_event_receipts for each row execute function private.tux_ops_prepared_receipt_fence_v1();
revoke all on function private.tux_ops_require_primary_binding_v1(uuid,uuid),private.tux_ops_prepare_primary_open_v1(uuid,uuid,uuid,text,uuid),private.tux_ops_ack_primary_hydration_v1(uuid,uuid,uuid,uuid,text),private.tux_ops_prepared_day_write_fence_v1(),private.tux_ops_prepared_receipt_fence_v1() from public,anon,authenticated,service_role;
-- Service-only preparation route. A binding is independently required and
-- stage rollout remains empty. Limit PIN checks by authenticated primary.
create table private.operations_multidevice_primary_open_attempts (
 shop_id uuid not null,device_id uuid not null,window_started_at timestamptz not null,attempts int not null check(attempts between 1 and 5),primary key(shop_id,device_id)
);
alter table private.operations_multidevice_primary_open_attempts enable row level security;
revoke all on private.operations_multidevice_primary_open_attempts from public,anon,authenticated,service_role;
create function public.tux_ops_managed_primary_open_gateway_v1(p_auth uuid,p_device uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare b private.operations_multidevice_primary_bindings%rowtype;a private.operations_multidevice_primary_open_attempts%rowtype;now_at timestamptz:=clock_timestamp();
begin
 b:=private.tux_ops_require_primary_binding_v1(p_auth,p_device);
 if p_action='PIN_CANDIDATES' and p_input='{}'::jsonb then
  select * into a from private.operations_multidevice_primary_open_attempts where shop_id=b.shop_id and device_id=p_device for update;
  if a.device_id is not null and a.window_started_at>now_at-interval '5 minutes' and a.attempts>=5 then raise exception 'TUX_MULTIDEVICE_OPEN_RATE_LIMIT';end if;
  insert into private.operations_multidevice_primary_open_attempts(shop_id,device_id,window_started_at,attempts) values(b.shop_id,p_device,now_at,1)
  on conflict(shop_id,device_id) do update set window_started_at=case when operations_multidevice_primary_open_attempts.window_started_at<=now_at-interval '5 minutes' then now_at else operations_multidevice_primary_open_attempts.window_started_at end,attempts=case when operations_multidevice_primary_open_attempts.window_started_at<=now_at-interval '5 minutes' then 1 else operations_multidevice_primary_open_attempts.attempts+1 end;
  return (select coalesce(jsonb_agg(jsonb_build_object('workerId',id,'pinHash',pin_hash) order by id),'[]') from public.workers where shop_id=b.shop_id and active);
 elsif p_action='PREPARE' and private.tux_ops_gateway_keys_v1(p_input,array['workerId','credentialDigest','activationId']) then
  return private.tux_ops_prepare_primary_open_v1(p_auth,p_device,(p_input->>'workerId')::uuid,p_input->>'credentialDigest',(p_input->>'activationId')::uuid);
 elsif p_action='ACK_HYDRATION' and private.tux_ops_gateway_keys_v1(p_input,array['activationId','hydrationId','genesisDigest']) then
  return private.tux_ops_ack_primary_hydration_v1(p_auth,p_device,(p_input->>'activationId')::uuid,(p_input->>'hydrationId')::uuid,p_input->>'genesisDigest');
 end if;
 raise exception 'TUX_MULTIDEVICE_OPEN_INVALID';
end $$;
revoke all on function public.tux_ops_managed_primary_open_gateway_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tux_ops_managed_primary_open_gateway_v1(uuid,uuid,text,jsonb) to service_role;
commit;
