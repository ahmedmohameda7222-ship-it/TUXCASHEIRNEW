-- Private isolated exact close. No live RPC, trigger or client activation.
begin;
create table private.operations_multidevice_close_outcomes (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,seal_id uuid not null,
 command_id uuid not null,device_id uuid not null,worker_id uuid not null,presence_id uuid not null,
 input_digest text not null,preview_digest text not null,reconciliation_id uuid not null,
 outcome jsonb not null,created_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id),unique(shop_id,command_id),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict,
 foreign key(reconciliation_id) references public.reconciliations(id) on delete restrict
);
alter table private.operations_multidevice_close_outcomes enable row level security;
revoke all on private.operations_multidevice_close_outcomes from public,anon,authenticated,service_role;
alter table private.operations_multidevice_writer_epochs add column retired_at timestamptz;
alter table private.operations_multidevice_writer_epochs add constraint ops_writer_retired_only_after_proof check(retired_at is null or (state='JOURNAL_VERIFIED' and retired_at>=verified_at));
drop index private.operations_multidevice_one_writer_per_shop;
create unique index operations_multidevice_one_writer_per_shop on private.operations_multidevice_writer_epochs(shop_id) where retired_at is null;

create function private.tux_ops_close_preview_internal_v1(s uuid,p_day uuid,p_seal uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare w private.operations_multidevice_writer_epochs%rowtype; r private.operations_multidevice_close_requests%rowtype;
 cash_out numeric; methods jsonb; facts jsonb; result jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||s::text,0));
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and business_day_id=p_day and seal_id=p_seal for update;
 select * into r from private.operations_multidevice_close_requests where shop_id=s and business_day_id=p_day and epoch=w.epoch for update;
 if w.epoch is null or w.state<>'JOURNAL_VERIFIED' or r.state<>'JOURNAL_VERIFIED'
 or private.tux_ops_protocol_journal_digest_v1(s,p_day,w.epoch,w.sealed_highwater) is distinct from w.sealed_digest
 then raise exception 'TUX_MULTIDEVICE_CLOSE_NOT_VERIFIED';end if;
 perform private.tux_ops_close_require_ready_v1(s,p_day,w.epoch,p_seal);
 if exists(select 1 from public.operations_sync_event_receipts r0 where r0.shop_id=s and r0.envelope_json->>'businessDayId'=p_day::text
 and not exists(select 1 from private.operations_multidevice_journal_receipts j where j.shop_id=s and j.business_day_id=p_day and j.epoch=w.epoch and j.event_id=r0.event_id and j.payload_digest=r0.payload_sha256))
 then raise exception 'TUX_MULTIDEVICE_JOURNAL_INCOMPLETE';end if;
 if exists(select 1 from public.reconciliations where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.admin_order_refunds ar join public.orders o on o.id=ar.order_id and o.shop_id=ar.shop_id where o.shop_id=s and o.business_day_id=p_day and ar.state='POSTED')
 or exists(select 1 from public.cashier_reconciliations where shop_id=s and business_day_id=p_day)
 then raise exception 'TUX_MULTIDEVICE_CLOSE_UNSUPPORTED_FINANCIAL_HISTORY';end if;
 if exists(select 1 from public.orders o where o.shop_id=s and o.business_day_id=p_day and o.status='DONE'
 and o.total_minor::numeric is distinct from (select coalesce(sum(p.allocated_minor),0) from public.payments p where p.shop_id=s and p.order_id=o.id))
 then raise exception 'TUX_MULTIDEVICE_CLOSE_PAYMENT_MISMATCH';end if;
 select (select coalesce(sum(amount_minor),0) from public.expenses where shop_id=s and business_day_id=p_day and kind='MANUAL' and paid_from='CASH' and deleted_at is null)
 +(select coalesce(sum(a.amount_minor),0) from private.direct_purchase_payments a join private.direct_purchases p on p.id=a.purchase_id where a.business_day_id=p_day and p.shop_id=s and a.paid_from='CASH') into cash_out;
 if cash_out<>0 and (select count(*) from private.tux_required_reconciliation_methods_v2(s,p_day,null) where logic_type='CASH')<>1 then raise exception 'TUX_MULTIDEVICE_CLOSE_PAYMENT_MISMATCH';end if;
 select jsonb_agg(jsonb_build_object('paymentMethodId',m.id,'label',m.display_name,'logicType',m.logic_type,
 'expectedMinor',(select coalesce(sum(p.allocated_minor),0) from public.payments p join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id where p.shop_id=s and o.business_day_id=p_day and o.status='DONE' and p.payment_method_id=m.id)-case when m.logic_type='CASH' then cash_out else 0 end) order by m.id)
 into methods from private.tux_required_reconciliation_methods_v2(s,p_day,null) m;
 if methods is null then raise exception 'TUX_MULTIDEVICE_CLOSE_PAYMENT_MISMATCH';end if;
 facts:=jsonb_build_object('orders',(select jsonb_agg(jsonb_build_array(o.id,o.operational_revision,o.status,o.total_minor) order by o.id) from public.orders o where o.shop_id=s and o.business_day_id=p_day),
 'payments',(select jsonb_agg(jsonb_build_array(p.id,p.order_id,p.payment_method_id,p.allocated_minor,p.logic_type_snapshot) order by p.id) from public.payments p join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id where p.shop_id=s and o.business_day_id=p_day),
 'configuration',(select max(version) from public.operations_configuration_snapshots where shop_id=s),'cashOut',cash_out,'seal',p_seal,'journal',w.sealed_digest);
 result:=jsonb_build_object('businessDayId',p_day,'epoch',w.epoch,'sealId',p_seal,'state','JOURNAL_VERIFIED','methods',methods);
 return result||jsonb_build_object('fingerprint',encode(sha256(convert_to((result||facts)::text,'UTF8')),'hex'));
end $$;

create function private.tux_ops_close_preview_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_seal uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare p private.operations_multidevice_presence%rowtype;
begin
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 return private.tux_ops_close_preview_internal_v1(p.shop_id,p_day,p_seal);
end $$;

create function private.tux_ops_close_finalize_v1(p_auth uuid,p_device uuid,p_day uuid,p_presence uuid,p_proof text,p_seal uuid,p_command uuid,p_preview text,p_counts jsonb) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;p private.operations_multidevice_presence%rowtype;x private.operations_multidevice_close_outcomes%rowtype;
 v_preview jsonb;v_method jsonb;v_count jsonb;v_actual bigint;v_expected bigint;v_reason text;v_digest text;
 v_rec uuid:=gen_random_uuid();v_at timestamptz;result jsonb;
begin
 if p_command is null or p_seal is null or length(coalesce(p_preview,''))<>64 or jsonb_typeof(p_counts) is distinct from 'array' or jsonb_array_length(p_counts)>100 or octet_length(p_counts::text)>32768 then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'TUX_MULTIDEVICE_UNSUPPORTED_ISOLATION';end if;
 select shop_id into s from public.devices where id=p_device and auth_user_id=p_auth;
 if s is null then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||s::text,0));
 perform 1 from public.devices d join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id join public.shops sh on sh.id=d.shop_id where d.id=p_device and d.shop_id=s and d.auth_user_id=p_auth and d.active and m.role='OPERATIONS_DEVICE' and m.active and sh.active and sh.lifecycle_state='ACTIVE' for share of d,m,sh;
 if not found then raise exception 'TUX_MULTIDEVICE_DEVICE_NOT_AUTHORIZED';end if;
 v_digest:=encode(sha256(convert_to(p_counts::text,'UTF8')),'hex');
 select * into x from private.operations_multidevice_close_outcomes where shop_id=s and business_day_id=p_day;
 if x.command_id is not null then
  if x.command_id<>p_command or x.device_id<>p_device or x.presence_id<>p_presence or x.seal_id<>p_seal or x.input_digest<>v_digest or x.preview_digest<>p_preview
   or not exists(select 1 from private.operations_multidevice_presence pr join public.workers w on w.shop_id=pr.shop_id and w.id=pr.worker_id where pr.id=p_presence and pr.shop_id=s and pr.business_day_id=p_day and pr.device_id=p_device and pr.worker_id=x.worker_id and pr.proof_digest=p_proof and w.active and pr.credential_digest=encode(sha256(convert_to(w.pin_hash,'UTF8')),'hex') and pr.expires_at>clock_timestamp())
  then raise exception 'TUX_MULTIDEVICE_CLOSE_REPLAY_CONFLICT';end if;
  return x.outcome;
 end if;
 p:=private.tux_ops_presence_verify_v1(p_auth,p_device,p_day,p_presence,p_proof);
 v_preview:=private.tux_ops_close_preview_internal_v1(s,p_day,p_seal);
 if v_preview->>'fingerprint' is distinct from p_preview then raise exception 'TUX_MULTIDEVICE_CLOSE_PREVIEW_STALE';end if;
 if jsonb_array_length(v_preview->'methods')<>jsonb_array_length(p_counts) then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
 v_at:=clock_timestamp();
 insert into public.reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at) values(v_rec,s,p_day,p.worker_id,v_at);
 for v_method in select value from jsonb_array_elements(v_preview->'methods') loop
  if (select count(*) from jsonb_array_elements(p_counts) y where y->>'paymentMethodId'=v_method->>'paymentMethodId')<>1 then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
  select value into v_count from jsonb_array_elements(p_counts) where value->>'paymentMethodId'=v_method->>'paymentMethodId';
  if jsonb_typeof(v_count->'actualMinor') is distinct from 'number' or (v_count->>'actualMinor')!~'^[0-9]{1,15}$' or exists(select 1 from jsonb_object_keys(v_count) k where k not in ('paymentMethodId','actualMinor','varianceReason')) then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
  v_actual:=(v_count->>'actualMinor')::bigint;v_expected:=(v_method->>'expectedMinor')::bigint;v_reason:=nullif(btrim(v_count->>'varianceReason'),'');
  if length(coalesce(v_reason,''))>500 or (v_actual<>v_expected and v_reason is null) then raise exception 'TUX_MULTIDEVICE_CLOSE_COUNTS_INVALID';end if;
  if v_actual<>v_expected and exists(select 1 from public.admin_reason_codes rc join public.business_shops bs on bs.business_id=rc.business_id and bs.shop_id=s where rc.family='CASH_VARIANCE' and rc.active and (rc.shop_id is null or rc.shop_id=s)) then raise exception 'TUX_MULTIDEVICE_CLOSE_REASON_CODE_REQUIRED';end if;
  insert into public.reconciliation_lines(id,shop_id,reconciliation_id,payment_method_id,payment_method_label_snapshot,logic_type_snapshot,expected_minor,actual_minor,difference_minor,variance_reason)
  values(gen_random_uuid(),s,v_rec,(v_method->>'paymentMethodId')::uuid,v_method->>'label',v_method->>'logicType',v_expected,v_actual,v_actual-v_expected,v_reason);
 end loop;
 perform private.assert_tux_business_day_financial_snapshot_v1(s,p_day);
 update public.worker_sessions set ended_at=v_at where shop_id=s and business_day_id=p_day and ended_at is null;
 update private.operations_multidevice_presence set revoked_at=coalesce(revoked_at,v_at) where shop_id=s and business_day_id=p_day;
 update public.business_days set status='CLOSED',ended_at=v_at,ended_by_worker_id=p.worker_id,close_idempotency_key='multidevice-close:'||p_command::text where shop_id=s and id=p_day and status='OPEN';
 if not found then raise exception 'TUX_MULTIDEVICE_DAY_NOT_OPEN';end if;
 update private.operations_multidevice_writer_epochs set retired_at=v_at where shop_id=s and business_day_id=p_day and seal_id=p_seal and retired_at is null;
 update private.operations_multidevice_close_requests set state='CLOSED' where shop_id=s and business_day_id=p_day and seal_id=p_seal;
 result:=jsonb_build_object('state','CLOSED','businessDayId',p_day,'sealId',p_seal,'reconciliationId',v_rec,'endedAt',v_at);
 insert into private.operations_multidevice_close_outcomes(shop_id,business_day_id,epoch,seal_id,command_id,device_id,worker_id,presence_id,input_digest,preview_digest,reconciliation_id,outcome)
 values(s,p_day,(v_preview->>'epoch')::bigint,p_seal,p_command,p_device,p.worker_id,p_presence,v_digest,p_preview,v_rec,result);
 return result;
end $$;
revoke all on function private.tux_ops_close_preview_internal_v1(uuid,uuid,uuid),private.tux_ops_close_preview_v1(uuid,uuid,uuid,uuid,text,uuid),private.tux_ops_close_finalize_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
create or replace function private.tux_ops_protocol_claim_writer_v1(p_auth uuid,p_device uuid,p_day uuid,p_activation uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid; w private.operations_multidevice_writer_epochs%rowtype;
begin
 if p_activation is null then raise exception 'TUX_MULTIDEVICE_ACTIVATION_INVALID';end if;
 s:=private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);
 select * into w from private.operations_multidevice_writer_epochs where shop_id=s and retired_at is null for update;
 if w.epoch is not null then
  if w.business_day_id<>p_day or w.writer_device_id<>p_device or w.activation_id<>p_activation then raise exception 'TUX_MULTIDEVICE_WRITER_ALREADY_CLAIMED';end if;
  return jsonb_build_object('epoch',w.epoch,'state',w.state);
 end if;
 -- A fresh protocol day must be claimed in the future *same opening
 -- transaction*, before any legacy or new-mode receipt and economic fact.
 -- An existing open day cannot be silently assigned a new empty journal.
 if exists(select 1 from public.operations_sync_event_receipts r where r.shop_id=s and r.envelope_json->>'businessDayId'=p_day::text)
 or exists(select 1 from public.orders where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.expenses where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.inventory_movements where shop_id=s and business_day_id=p_day)
 or exists(select 1 from private.direct_purchase_payments p join private.direct_purchases dp on dp.id=p.purchase_id where dp.shop_id=s and p.business_day_id=p_day)
 or exists(select 1 from public.reconciliations where shop_id=s and business_day_id=p_day)
 or exists(select 1 from public.cashier_reconciliations where shop_id=s and business_day_id=p_day)
 then raise exception 'TUX_MULTIDEVICE_EXISTING_HISTORY_REQUIRES_RECOVERY';end if;
 insert into private.operations_multidevice_writer_epochs(shop_id,business_day_id,writer_device_id,activation_id)
 values(s,p_day,p_device,p_activation) returning * into w;
 return jsonb_build_object('epoch',w.epoch,'state',w.state);
end $$;

commit;
