-- Dormant managed-primary manual expenses and online-only canonical purchases.
-- No public RPC, activation, synthetic purchase outbox event or broad V1 patch.
begin;
create table private.operations_multidevice_local_expense_receipts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,
 command_kind text not null check(command_kind in ('RECORD_EXPENSE','EDIT_EXPENSE','DELETE_EXPENSE')),
 expense_id uuid not null,expense_revision bigint not null check(expense_revision>=0),worker_id uuid not null,
 event_id uuid not null unique,writer_sequence bigint not null,input_digest text not null check(input_digest~'^[0-9a-f]{64}$'),
 payload_digest text not null check(payload_digest~'^[0-9a-f]{64}$'),plan_digest text not null check(plan_digest~'^[0-9a-f]{64}$'),
 primary key(shop_id,business_day_id,epoch,command_id),unique(shop_id,business_day_id,expense_id,expense_revision),
 foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_local_expense_receipts enable row level security;
revoke all on private.operations_multidevice_local_expense_receipts from public,anon,authenticated,service_role;
-- Match ECMAScript String.trim for the original local domain input.
create function private.tux_ops_expense_trim_v1(v text) returns text language sql immutable strict set search_path=pg_catalog as $$
 select btrim(v,chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(32)||case when getdatabaseencoding()='UTF8' then chr(160)||chr(5760)||(select string_agg(chr(i),'') from generate_series(8192,8202) i)||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279) else '' end)
$$;
create function private.tux_ops_materialize_local_expense_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_kind text,p_input jsonb,p_env jsonb,p_digest text,p_plan jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_local_expense_receipts%rowtype;old_exp public.expenses%rowtype;day public.business_days%rowtype;
 x jsonb:=p_env#>'{payload,expense}';lc jsonb:=p_env#>'{payload,expense,lifecycle}';want jsonb;want_plan jsonb;val jsonb;ev uuid;seq bigint;exp uuid;rev bigint;prev bigint;actor uuid;stamp text;at_time timestamptz;etype text;h text;ph text;prior text;result text;desc_text text;note_text text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 etype:=case p_kind when 'RECORD_EXPENSE' then 'EXPENSE_CREATED' when 'EDIT_EXPENSE' then 'EXPENSE_EDITED' when 'DELETE_EXPENSE' then 'EXPENSE_DELETED' end;
 if etype is null or p_command is null or p_digest is null or p_digest!~'^[0-9a-f]{64}$'
 or not coalesce(private.tux_ops_gateway_keys_v1(p_env,array['eventId','shopId','businessDayId','aggregateType','aggregateId','aggregateRevision','eventType','idempotencyKey','payloadVersion','payload','createdAt','writerProtocolVersion','writerEpoch','writerSequence','writerDeviceId']),false)
 or p_env->>'writerProtocolVersion' is distinct from '1' or p_env->>'writerEpoch' is distinct from p_epoch::text or p_env->>'writerDeviceId' is distinct from p_device::text or p_env->>'shopId' is distinct from s::text or p_env->>'businessDayId' is distinct from p_day::text or p_env->>'eventType' is distinct from etype or p_env->>'aggregateType' is distinct from 'EXPENSE' or p_env->>'payloadVersion' is distinct from '1'
 or not coalesce(private.tux_ops_gateway_keys_v1(p_env->'payload',array['eventType','version','expense']),false) or p_env#>>'{payload,eventType}' is distinct from etype or p_env#>>'{payload,version}' is distinct from '1'
 or not coalesce(private.tux_ops_gateway_keys_v1(x,array['id','shopId','businessDayId','kind','description','amountMinor','paidFrom','note','orderId','createdByWorkerId','createdAt','lifecycle']),false)
 or not coalesce(private.tux_ops_gateway_keys_v1(lc,array['revision','updatedAt','updatedByWorkerId','deletedAt','deletedByWorkerId']),false)
 or x->>'kind' is distinct from 'MANUAL' or x->'orderId' is distinct from 'null'::jsonb or x->>'shopId' is distinct from s::text or x->>'businessDayId' is distinct from p_day::text then raise exception 'TUX_MULTIDEVICE_EXPENSE_INVALID';end if;
 ev:=(p_env->>'eventId')::uuid;seq:=(p_env->>'writerSequence')::bigint;exp:=(x->>'id')::uuid;stamp:=p_env->>'createdAt';at_time:=stamp::timestamptz;rev:=(lc->>'revision')::bigint;
 actor:=(case p_kind when 'RECORD_EXPENSE' then x->>'createdByWorkerId' when 'EDIT_EXPENSE' then lc->>'updatedByWorkerId' else lc->>'deletedByWorkerId' end)::uuid;
 if ev is null or seq is null or seq not between 1 and 1000000 or exp is null or at_time is null or actor is null or rev is null or rev not between 0 and 9007199254740991 or p_env->>'aggregateId' is distinct from exp::text or p_env->>'aggregateRevision' is distinct from rev::text or p_env->>'idempotencyKey' is distinct from 'expense:'||exp::text||':'||rev::text||':'||etype then raise exception 'TUX_MULTIDEVICE_EXPENSE_INVALID';end if;
 if p_kind='RECORD_EXPENSE' then
  if not coalesce(private.tux_ops_gateway_keys_v1(p_input,array['description','amountMinor','paidFrom','note']),false) or exp<>p_command or rev<>0 then raise exception 'TUX_MULTIDEVICE_EXPENSE_INVALID';end if;
 else
  if not coalesce(private.tux_ops_gateway_keys_v1(p_input,case when p_kind='EDIT_EXPENSE' then array['expenseId','expectedExpenseRevision','description','amountMinor','paidFrom','note'] else array['expenseId','expectedExpenseRevision'] end),false)
    or p_input->>'expenseId' is distinct from exp::text or jsonb_typeof(p_input->'expectedExpenseRevision') is distinct from 'number' or (p_input->>'expectedExpenseRevision')!~'^[0-9]+$' then raise exception 'TUX_MULTIDEVICE_EXPENSE_INVALID';end if;
  prev:=(p_input->>'expectedExpenseRevision')::bigint;if prev not between 0 and 9007199254740990 or rev<>prev+1 then raise exception 'TUX_MULTIDEVICE_EXPENSE_REVISION_CONFLICT';end if;
 end if;
 if p_kind<>'DELETE_EXPENSE' then
  if jsonb_typeof(p_input->'description') is distinct from 'string' or jsonb_typeof(p_input->'amountMinor') is distinct from 'number' or (p_input->>'amountMinor')!~'^[1-9][0-9]*$' or (p_input->>'amountMinor')::numeric>9007199254740991 or not coalesce(p_input->>'paidFrom' in ('CASH','OTHER'),false) or jsonb_typeof(p_input->'note') not in ('string','null') then raise exception 'TUX_MULTIDEVICE_EXPENSE_INVALID';end if;
  desc_text:=private.tux_ops_expense_trim_v1(p_input->>'description');note_text:=nullif(private.tux_ops_expense_trim_v1(p_input->>'note'),'');
  if char_length(desc_text) not between 1 and 160 or char_length(coalesce(note_text,''))>500 then raise exception 'TUX_MULTIDEVICE_EXPENSE_INVALID';end if;
  val:=jsonb_build_object('description',desc_text,'amountMinor',p_input->'amountMinor','paidFrom',p_input->'paidFrom','note',note_text);
 end if;
 -- Construct the exact existing remoteMaterializer expense mutation, not a
 -- client-supplied arbitrary row/extra table operation.
 want_plan:=jsonb_build_object('eventId',p_env->'eventId','shopId',p_env->'shopId','idempotencyKey',p_env->'idempotencyKey','eventType',p_env->'eventType','mutations',jsonb_build_array(jsonb_build_object('table','expenses','mode',case when p_kind='RECORD_EXPENSE' then 'UPSERT' else 'UPDATE' end,'conflictColumns','["id"]'::jsonb,'row',jsonb_build_object('id',x->'id','shop_id',x->'shopId','business_day_id',x->'businessDayId','kind',x->'kind','description',x->'description','amount_minor',x->'amountMinor','paid_from',x->'paidFrom','note',x->'note','order_id',null,'created_by_worker_id',x->'createdByWorkerId','created_at',x->'createdAt','updated_at',coalesce(nullif(lc->'deletedAt','null'),nullif(lc->'updatedAt','null'),x->'createdAt'),'lifecycle_revision',lc->'revision','lifecycle_updated_at',lc->'updatedAt','lifecycle_updated_by_worker_id',lc->'updatedByWorkerId','deleted_at',lc->'deletedAt','deleted_by_worker_id',lc->'deletedByWorkerId','snapshot_json',x),'guard',jsonb_build_object('kind','MONOTONIC_REVISION','column','lifecycle_revision','incomingRevision',lc->'revision'))));
 if p_plan is distinct from want_plan then raise exception 'TUX_MULTIDEVICE_EXPENSE_PLAN_MISMATCH';end if;
 h:=encode(sha256(convert_to(jsonb_build_object('kind',p_kind,'input',p_input)::text,'UTF8')),'hex');ph:=encode(sha256(convert_to(p_plan::text,'UTF8')),'hex');
 select * into r from private.operations_multidevice_local_expense_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.command_kind<>p_kind or r.expense_id<>exp or r.expense_revision<>rev or r.worker_id<>actor or r.event_id<>ev or r.writer_sequence<>seq or r.input_digest<>h or r.payload_digest<>p_digest or r.plan_digest<>ph or not exists(select 1 from public.operations_sync_event_receipts where event_id=ev and shop_id=s and envelope_json=p_env and payload_sha256=p_digest) then raise exception 'TUX_MULTIDEVICE_EXPENSE_COMMAND_CONFLICT';end if;
 else
  if w.state='JOURNAL_VERIFIED' then raise exception 'TUX_MULTIDEVICE_ADMISSION_FENCED';end if;
  if exists(select 1 from private.operations_multidevice_local_pos_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) or exists(select 1 from private.operations_multidevice_local_done_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) or exists(select 1 from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) then raise exception 'TUX_MULTIDEVICE_EXPENSE_COMMAND_CONFLICT';end if;
  if (select count(*) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 or (select coalesce(max(writer_sequence),0) from private.operations_multidevice_journal_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch)<>seq-1 then raise exception 'TUX_MULTIDEVICE_LOCAL_PREDECESSOR_REQUIRED';end if;
  select * into day from public.business_days where shop_id=s and id=p_day for update;
  if day.status is distinct from 'OPEN' or at_time<day.started_at or private.business_day_requires_recovery_v1(day.started_at,at_time) then raise exception 'TUX_BUSINESS_DAY_RECOVERY_REQUIRED';end if;
  if not exists(select 1 from public.worker_sessions where shop_id=s and business_day_id=p_day and worker_id=actor and device_id=p_device and started_at<=at_time and (ended_at is null or ended_at>=at_time)) then raise exception 'TUX_MULTIDEVICE_WORKER_NOT_AUTHORIZED';end if;
  select * into old_exp from public.expenses where id=exp for update;
  if p_kind='RECORD_EXPENSE' then
   if old_exp.id is not null then raise exception 'TUX_MULTIDEVICE_EXPENSE_REVISION_CONFLICT';end if;
   want:=jsonb_build_object('id',exp,'shopId',s,'businessDayId',p_day,'kind','MANUAL','orderId',null,'createdByWorkerId',actor,'createdAt',stamp,'lifecycle',jsonb_build_object('revision',0,'updatedAt',null,'updatedByWorkerId',null,'deletedAt',null,'deletedByWorkerId',null))||val;
  else
   if old_exp.id is null or old_exp.shop_id<>s or old_exp.business_day_id<>p_day or old_exp.kind<>'MANUAL' or old_exp.deleted_at is not null or old_exp.lifecycle_revision<>prev or jsonb_typeof(old_exp.snapshot_json) is distinct from 'object' or at_time<coalesce(old_exp.lifecycle_updated_at,old_exp.created_at) then raise exception 'TUX_MULTIDEVICE_EXPENSE_REVISION_CONFLICT';end if;
   if p_kind='EDIT_EXPENSE' then want:=old_exp.snapshot_json||val||jsonb_build_object('lifecycle',(old_exp.snapshot_json->'lifecycle')||jsonb_build_object('revision',rev,'updatedAt',stamp,'updatedByWorkerId',actor));
   else want:=old_exp.snapshot_json||jsonb_build_object('lifecycle',(old_exp.snapshot_json->'lifecycle')||jsonb_build_object('revision',rev,'deletedAt',stamp,'deletedByWorkerId',actor));end if;
  end if;
  if x is distinct from want then raise exception 'TUX_MULTIDEVICE_EXPENSE_INPUT_MISMATCH';end if;
  if coalesce((select sum(amount_minor::numeric) from public.expenses where shop_id=s and business_day_id=p_day and kind='MANUAL' and deleted_at is null and id<>exp),0)+(case when p_kind='DELETE_EXPENSE' then 0 else (x->>'amountMinor')::numeric end)>9007199254740991 then raise exception 'TUX_MULTIDEVICE_EXPENSE_TOTAL_OVERFLOW';end if;
 end if;
 prior:=coalesce(current_setting('tux.managed_receipt_context',true),'');perform set_config('tux.managed_receipt_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'eventId',ev,'digest',p_digest)::text,true);
 result:=private.ingest_tux_operations_materialization_with_day_fence_v1(p_auth,p_device,p_env,p_digest,p_plan,false);
 if result not in ('APPLIED','REPLAY') then raise exception 'TUX_MULTIDEVICE_RECEIPT_INVALID';end if;
 perform private.tux_ops_protocol_register_receipt_v1(p_auth,p_device,p_day,p_epoch,seq,ev);
 if r.command_id is null then insert into private.operations_multidevice_local_expense_receipts(shop_id,business_day_id,epoch,command_id,command_kind,expense_id,expense_revision,worker_id,event_id,writer_sequence,input_digest,payload_digest,plan_digest) values(s,p_day,p_epoch,p_command,p_kind,exp,rev,actor,ev,seq,h,p_digest,ph);end if;
 perform set_config('tux.managed_receipt_context',prior,true);return 'ACKNOWLEDGED';
exception when others then perform set_config('tux.managed_receipt_context',coalesce(prior,''),true);raise;
end $$;
revoke all on function private.tux_ops_expense_trim_v1(text),private.tux_ops_materialize_local_expense_v1(uuid,uuid,uuid,bigint,uuid,text,jsonb,jsonb,text,jsonb) from public,anon,authenticated,service_role;

-- Worker purchases are authoritative only online. Original purchase engine
-- owns actual units, supplier, finance mappings, valuation and stock effects.
create table private.operations_multidevice_purchase_receipts (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,command_kind text not null default 'RECORD_PURCHASE' check(command_kind='RECORD_PURCHASE'),
 worker_id uuid not null,worker_session_id uuid not null,purchase_id uuid not null unique references private.direct_purchases(id),
 journal_highwater bigint not null,journal_digest text not null check(journal_digest~'^[0-9a-f]{64}$'),input_digest text not null check(input_digest~'^[0-9a-f]{64}$'),receipt jsonb not null,
 primary key(shop_id,business_day_id,epoch,command_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
-- Definite business refusal is an immutable negative command receipt. A lost
-- reply can never become a later successful purchase after correcting fields.
create table private.operations_multidevice_purchase_rejections (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,command_kind text not null default 'RECORD_PURCHASE' check(command_kind='RECORD_PURCHASE'),
 worker_id uuid not null,worker_session_id uuid not null,journal_highwater bigint not null,journal_digest text not null check(journal_digest~'^[0-9a-f]{64}$'),input_digest text not null check(input_digest~'^[0-9a-f]{64}$'),receipt jsonb not null,
 primary key(shop_id,business_day_id,epoch,command_id),foreign key(shop_id,business_day_id,epoch) references private.operations_multidevice_writer_epochs(shop_id,business_day_id,epoch) on delete restrict
);
alter table private.operations_multidevice_purchase_rejections enable row level security;
revoke all on private.operations_multidevice_purchase_rejections from public,anon,authenticated,service_role;
create function private.tux_ops_store_purchase_rejection_v1(s uuid,d uuid,e bigint,c uuid,w uuid,ws uuid,hw bigint,jd text,h text,code text) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare response jsonb;
begin
 if code is null or code!~'^[a-z_]{1,80}$' or code='idempotency_conflict' then raise exception 'TUX_MULTIDEVICE_PURCHASE_COMMAND_CONFLICT';end if;
 response:=jsonb_build_object('status','SERVER_REJECTED','ok',false,'code',code,'shopId',s,'businessDayId',d,'writerEpoch',e,'commandId',c,'workerId',w,'journalHighwater',hw,'journalDigest',jd);
 insert into private.operations_multidevice_purchase_rejections(shop_id,business_day_id,epoch,command_id,worker_id,worker_session_id,journal_highwater,journal_digest,input_digest,receipt) values(s,d,e,c,w,ws,hw,jd,h,response);return response;
end $$;
revoke all on function private.tux_ops_store_purchase_rejection_v1(uuid,uuid,bigint,uuid,uuid,uuid,bigint,text,text,text) from public,anon,authenticated,service_role;
create table private.operations_multidevice_purchase_sync_proofs (
 shop_id uuid not null,business_day_id uuid not null,epoch bigint not null,command_id uuid not null,proof_digest text not null check(proof_digest~'^[0-9a-f]{64}$'),proof jsonb not null,confirmed_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,business_day_id,epoch,command_id,proof_digest),foreign key(shop_id,business_day_id,epoch,command_id) references private.operations_multidevice_purchase_receipts(shop_id,business_day_id,epoch,command_id) on delete restrict
);
alter table private.operations_multidevice_purchase_receipts enable row level security;
alter table private.operations_multidevice_purchase_sync_proofs enable row level security;
revoke all on private.operations_multidevice_purchase_receipts,private.operations_multidevice_purchase_sync_proofs from public,anon,authenticated,service_role;
create function private.tux_ops_primary_purchase_totals_v1(s uuid,d uuid) returns jsonb language sql stable set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('totalMinor',coalesce(sum(a.amount_minor),0),'cashMinor',coalesce(sum(a.amount_minor) filter(where a.paid_from='CASH'),0)) from private.direct_purchase_payments a join private.direct_purchases p on p.id=a.purchase_id where p.shop_id=s and a.business_day_id=d
$$;
create function private.tux_ops_record_primary_purchase_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_worker uuid,p_session uuid,p_highwater bigint,p_journal_digest text,p_input jsonb,p_factors jsonb) returns jsonb
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;w private.operations_multidevice_writer_epochs%rowtype;r private.operations_multidevice_purchase_receipts%rowtype;negative private.operations_multidevice_purchase_rejections%rowtype;actor record;start_at timestamptz;h text;line jsonb;factor bigint;expected bigint;item uuid;receipt jsonb;result jsonb;purchase uuid;prior text;total numeric:=0;seen uuid[]:='{}';
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);w:=private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 if p_command is null or p_worker is null or p_session is null or p_highwater is null or p_highwater not between 0 and 1000000 or p_journal_digest is null or p_journal_digest!~'^[0-9a-f]{64}$' or not coalesce(private.tux_ops_gateway_keys_v1(p_input,array['commandId','supplierId','note','paidFrom','lines']),false) or p_input->>'commandId' is distinct from p_command::text or not coalesce(p_input->>'paidFrom' in ('CASH','OTHER'),false) or jsonb_typeof(p_input->'lines') is distinct from 'array' or jsonb_array_length(p_input->'lines') not between 1 and 50 or jsonb_typeof(p_factors) is distinct from 'array' or jsonb_array_length(p_factors)<>jsonb_array_length(p_input->'lines') or octet_length(p_input::text)>32768 or octet_length(p_factors::text)>32768 or jsonb_typeof(p_input->'supplierId') not in ('string','null') or jsonb_typeof(p_input->'note') not in ('string','null') or char_length(coalesce(p_input->>'note',''))>500 then raise exception 'TUX_MULTIDEVICE_PURCHASE_INVALID';end if;
 h:=encode(sha256(convert_to(jsonb_build_object('input',p_input,'expectedUnitFactors',p_factors)::text,'UTF8')),'hex');
 select * into negative from private.operations_multidevice_purchase_rejections where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if negative.command_id is not null then
  if negative.worker_id<>p_worker or negative.worker_session_id<>p_session or negative.journal_highwater<>p_highwater or negative.journal_digest<>p_journal_digest or negative.input_digest<>h then raise exception 'TUX_MULTIDEVICE_PURCHASE_COMMAND_CONFLICT';end if;
  return negative.receipt;
 end if;
 select * into r from private.operations_multidevice_purchase_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is not null then
  if r.worker_id<>p_worker or r.worker_session_id<>p_session or r.journal_highwater<>p_highwater or r.journal_digest<>p_journal_digest or r.input_digest<>h then raise exception 'TUX_MULTIDEVICE_PURCHASE_COMMAND_CONFLICT';end if;
  return r.receipt;
 end if;
 if w.state<>'OPEN' or exists(select 1 from private.operations_multidevice_purchase_receipts p where p.shop_id=s and p.business_day_id=p_day and p.epoch=p_epoch and not exists(select 1 from private.operations_multidevice_purchase_sync_proofs q where q.shop_id=p.shop_id and q.business_day_id=p.business_day_id and q.epoch=p.epoch and q.command_id=p.command_id)) then raise exception 'TUX_MULTIDEVICE_PURCHASE_SYNC_REQUIRED';end if;
 if private.tux_ops_protocol_journal_digest_v1(s,p_day,p_epoch,p_highwater) is distinct from p_journal_digest then raise exception 'TUX_MULTIDEVICE_PURCHASE_JOURNAL_REQUIRED';end if;
 if exists(select 1 from private.operations_multidevice_local_expense_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) or exists(select 1 from private.operations_multidevice_local_pos_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) or exists(select 1 from private.operations_multidevice_local_done_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) or exists(select 1 from private.operations_multidevice_commands where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command) or exists(select 1 from private.direct_purchase_commands where shop_id=s and command_id=p_command::text) then raise exception 'TUX_MULTIDEVICE_PURCHASE_COMMAND_CONFLICT';end if;
 select * into actor from private.direct_purchase_worker_v1(p_auth,p_device,s,p_session,p_worker);
 if actor.business_day_id is distinct from p_day then raise exception 'TUX_MULTIDEVICE_WORKER_NOT_AUTHORIZED';end if;
 select started_at into start_at from public.business_days where shop_id=s and id=p_day;
 if private.business_day_requires_recovery_v1(start_at,clock_timestamp()) then return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,'business_day_recovery_required');end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-direct-purchase:'||s::text,0));
 if (select count(distinct value->>'inventoryItemId') from jsonb_array_elements(p_input->'lines'))<>jsonb_array_length(p_input->'lines') then return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,'duplicate_item');end if;
 for line in select value from jsonb_array_elements(p_input->'lines') order by value->>'inventoryItemId' loop
  if not coalesce(private.tux_ops_gateway_keys_v1(line,array['inventoryItemId','purchaseUnitLabel','quantityMicros','unitCostMinor']),false) or jsonb_typeof(line->'quantityMicros') is distinct from 'number' or (line->>'quantityMicros')!~'^[1-9][0-9]*$' or jsonb_typeof(line->'unitCostMinor') is distinct from 'number' or (line->>'unitCostMinor')!~'^[0-9]+$' or (line->>'quantityMicros')::numeric>9007199254740991 or (line->>'unitCostMinor')::numeric>9007199254740991 or jsonb_typeof(line->'purchaseUnitLabel') is distinct from 'string' or char_length(btrim(line->>'purchaseUnitLabel')) not between 1 and 80 then return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,'purchase_line_invalid');end if;
  item:=(line->>'inventoryItemId')::uuid;if item is null or item=any(seen) then return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,'duplicate_item');end if;seen:=array_append(seen,item);
  if (select count(*) from jsonb_array_elements(p_factors) f where f->>'inventoryItemId'=item::text)<>1 or exists(select 1 from jsonb_array_elements(p_factors) f where not coalesce(private.tux_ops_gateway_keys_v1(f,array['inventoryItemId','factorMicros']),false) or jsonb_typeof(f->'factorMicros') is distinct from 'number' or (f->>'factorMicros')!~'^[1-9][0-9]*$' or (f->>'factorMicros')::numeric>9007199254740991) then raise exception 'TUX_MULTIDEVICE_PURCHASE_INVALID';end if;
  select (f->>'factorMicros')::bigint into expected from jsonb_array_elements(p_factors) f where f->>'inventoryItemId'=item::text;
  perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||s::text||':'||item::text,0));factor:=private.resolve_inventory_unit_factor_v1(s,item,line->>'purchaseUnitLabel');
  if factor is distinct from expected then return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,'purchase_unit_changed');end if;
  total:=total+round((line->>'quantityMicros')::numeric*(line->>'unitCostMinor')::numeric/1000000);
 end loop;
 if total<=0 or total>9007199254740991 then return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,'purchase_amount_invalid');end if;
 prior:=coalesce(current_setting('tux.managed_purchase_context',true),'');perform set_config('tux.managed_purchase_context',jsonb_build_object('shopId',s,'dayId',p_day,'epoch',p_epoch,'deviceId',p_device,'workerId',p_worker,'commandId',p_command)::text,true);
 result:=private.direct_purchase_command_v1(actor.business_id,s,null,p_worker,actor.actor_name,false,p_day,p_input||jsonb_build_object('type','purchase.create','shopId',s,'workerId',p_worker,'sessionId',p_session));
 if result->>'ok' is distinct from 'true' then perform set_config('tux.managed_purchase_context',prior,true);return private.tux_ops_store_purchase_rejection_v1(s,p_day,p_epoch,p_command,p_worker,p_session,p_highwater,p_journal_digest,h,result->>'code');end if;
 purchase:=(result->>'purchaseId')::uuid;
 if purchase is null or result->>'idempotentReplay'='true' or (select count(*) from private.direct_purchase_lines where purchase_id=purchase)<>cardinality(seen) or (select sum(amount_minor) from private.direct_purchase_payments where purchase_id=purchase) is distinct from total then raise exception 'TUX_MULTIDEVICE_PURCHASE_RECEIPT_INVALID';end if;
 receipt:=jsonb_build_object('status','SERVER_COMMITTED_NEEDS_SYNC','shopId',s,'businessDayId',p_day,'writerEpoch',p_epoch,'commandId',p_command,'purchaseId',purchase,'workerId',p_worker,'journalHighwater',p_highwater,'journalDigest',p_journal_digest,'totalMinor',total,'paidFrom',p_input->>'paidFrom','movementIds',(select jsonb_agg(movement_id order by movement_id) from private.direct_purchase_lines where purchase_id=purchase),'purchasePayments',private.tux_ops_primary_purchase_totals_v1(s,p_day));
 insert into private.operations_multidevice_purchase_receipts(shop_id,business_day_id,epoch,command_id,worker_id,worker_session_id,purchase_id,journal_highwater,journal_digest,input_digest,receipt) values(s,p_day,p_epoch,p_command,p_worker,p_session,purchase,p_highwater,p_journal_digest,h,receipt);
 perform set_config('tux.managed_purchase_context',prior,true);return receipt;
exception when others then perform set_config('tux.managed_purchase_context',coalesce(prior,''),true);raise;
end $$;
-- No older Operations worker purchase can bypass the typed managed authority.
-- Owner/Admin mutations keep their existing direct purchase semantics.
create function private.tux_ops_managed_purchase_fence_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare w private.operations_multidevice_writer_epochs%rowtype;expected text;
begin
 if new.movement_type<>'PURCHASE_RECEIPT' or new.source_kind<>'OPERATIONS' then return new;end if;
 select e.* into w from private.operations_multidevice_writer_epochs e join private.operations_multidevice_gateway_capabilities c on c.shop_id=e.shop_id and c.business_day_id=e.business_day_id and c.epoch=e.epoch where e.shop_id=new.shop_id and e.business_day_id=new.business_day_id for share of e,c;
 if w.epoch is null then return new;end if;
 expected:=jsonb_build_object('shopId',new.shop_id,'dayId',new.business_day_id,'epoch',w.epoch,'deviceId',w.writer_device_id,'workerId',new.worker_id,'commandId',new.command_id)::text;
 if current_setting('tux.managed_purchase_context',true) is distinct from expected then raise exception 'TUX_MULTIDEVICE_LEGACY_PURCHASE_FENCED';end if;return new;
end $$;
create trigger tux_managed_purchase_fence before insert on public.inventory_movements for each row execute function private.tux_ops_managed_purchase_fence_v1();
create function private.tux_ops_ack_primary_purchase_sync_v1(p_auth uuid,p_device uuid,p_day uuid,p_epoch bigint,p_command uuid,p_proof jsonb) returns text
language plpgsql set search_path=pg_catalog,public,private as $$
declare s uuid;r private.operations_multidevice_purchase_receipts%rowtype;old private.operations_multidevice_purchase_sync_proofs%rowtype;stock jsonb;totals jsonb;h text;
begin
 s:=private.tux_ops_gateway_require_enabled_v1(p_auth,p_device,p_day,p_epoch);perform private.tux_ops_protocol_lock_scope_v1(p_auth,p_device,p_day);perform private.tux_ops_protocol_writer_v1(s,p_device,p_day,p_epoch);
 select * into r from private.operations_multidevice_purchase_receipts where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command;
 if r.command_id is null or not coalesce(private.tux_ops_gateway_keys_v1(p_proof,array['stock','purchasePayments']),false) then raise exception 'TUX_MULTIDEVICE_PURCHASE_RECEIPT_INVALID';end if;
 h:=encode(sha256(convert_to(p_proof::text,'UTF8')),'hex');
 select * into old from private.operations_multidevice_purchase_sync_proofs where shop_id=s and business_day_id=p_day and epoch=p_epoch and command_id=p_command and proof_digest=h;
 if old.command_id is not null then if old.proof is distinct from p_proof then raise exception 'TUX_MULTIDEVICE_PURCHASE_COMMAND_CONFLICT';end if;return 'SYNC_CONFIRMED';end if;
 stock:=private.tux_ops_stock_baseline_snapshot_v1(s);totals:=private.tux_ops_primary_purchase_totals_v1(s,p_day);
 if stock->>'state'<>'MATCHABLE' or stock is distinct from p_proof->'stock' or totals is distinct from p_proof->'purchasePayments' then return 'SYNC_REQUIRED';end if;
 insert into private.operations_multidevice_purchase_sync_proofs(shop_id,business_day_id,epoch,command_id,proof_digest,proof) values(s,p_day,p_epoch,p_command,h,p_proof);return 'SYNC_CONFIRMED';
end $$;
create function private.tux_ops_pending_purchase_close_fence_v1() returns trigger language plpgsql set search_path=pg_catalog,public,private as $$
begin
 if new.state is distinct from old.state and new.state<>'OPEN' and exists(select 1 from private.operations_multidevice_purchase_receipts p where p.shop_id=new.shop_id and p.business_day_id=new.business_day_id and p.epoch=new.epoch and not exists(select 1 from private.operations_multidevice_purchase_sync_proofs q where q.shop_id=p.shop_id and q.business_day_id=p.business_day_id and q.epoch=p.epoch and q.command_id=p.command_id)) then raise exception 'TUX_MULTIDEVICE_PURCHASE_SYNC_REQUIRED';end if;return new;
end $$;
create trigger tux_pending_purchase_close_fence before update of state on private.operations_multidevice_writer_epochs for each row execute function private.tux_ops_pending_purchase_close_fence_v1();
revoke all on function private.tux_ops_primary_purchase_totals_v1(uuid,uuid),private.tux_ops_record_primary_purchase_v1(uuid,uuid,uuid,bigint,uuid,uuid,uuid,bigint,text,jsonb,jsonb),private.tux_ops_ack_primary_purchase_sync_v1(uuid,uuid,uuid,bigint,uuid,jsonb),private.tux_ops_managed_purchase_fence_v1(),private.tux_ops_pending_purchase_close_fence_v1() from public,anon,authenticated,service_role;
commit;
