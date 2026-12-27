begin;
-- Immutable effective mapping history for late/offline payment attribution.
-- Seed only the last *proven* mapping timestamp. Never infer earlier accounts
-- from today's mapping, even if a past command/receipt is already ACKed.
create table private.finance_payment_mapping_history (
 business_id uuid not null,
 shop_id uuid not null,
 payment_method_id uuid not null,
 finance_account_id uuid not null,
 valid_from timestamptz not null,
 valid_to timestamptz,
 primary key(business_id,shop_id,payment_method_id,valid_from),
 foreign key(business_id,shop_id) references public.business_shops(business_id,shop_id) on delete restrict,
 foreign key(shop_id,payment_method_id) references public.payment_methods(shop_id,id) on delete restrict,
 foreign key(business_id,finance_account_id) references public.finance_accounts(business_id,id) on delete restrict,
 check(valid_to is null or valid_to>valid_from)
);
create unique index finance_payment_mapping_history_open_idx on private.finance_payment_mapping_history(business_id,shop_id,payment_method_id) where valid_to is null;
alter table private.finance_payment_mapping_history enable row level security;
revoke all on private.finance_payment_mapping_history from public,anon,authenticated,service_role;
lock table public.payment_method_finance_accounts in share row exclusive mode;
insert into private.finance_payment_mapping_history(business_id,shop_id,payment_method_id,finance_account_id,valid_from)
select business_id,shop_id,payment_method_id,finance_account_id,updated_at
from public.payment_method_finance_accounts where active;

-- The canonical setter and link wrapper take the same shop lock before
-- account row locks. Use the actual serialized change time for real remaps;
-- no-op saves cannot invalidate the effective timestamp.
create function private.fence_finance_mapping_history_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_previous_end timestamptz;
begin
 if tg_op='UPDATE' and (old.business_id,old.shop_id,old.payment_method_id) is distinct from (new.business_id,new.shop_id,new.payment_method_id) then
   raise exception 'TUX_FINANCE_MAPPING_IDENTITY_IMMUTABLE';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-finance-mapping:'||new.business_id::text||':'||new.shop_id::text,0));
 if tg_op='UPDATE' then
   if (old.finance_account_id,old.active) is not distinct from (new.finance_account_id,new.active) then
     new.updated_at:=old.updated_at;
   else
     new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
   end if;
 else
   -- Canonical setters supply the table transaction-time default, which may
   -- precede lock waits. Timestamp the first link after acquiring the lock.
   -- A privileged seed/import with an explicit old time is not inferred here.
   if new.updated_at=transaction_timestamp() then
     new.updated_at:=clock_timestamp();
     new.created_at:=new.updated_at;
   end if;
   select max(valid_to) into v_previous_end from private.finance_payment_mapping_history
   where business_id=new.business_id and shop_id=new.shop_id and payment_method_id=new.payment_method_id;
   new.updated_at:=greatest(new.updated_at,v_previous_end);
 end if;
 return new;
end $$;
revoke all on function private.fence_finance_mapping_history_v1() from public,anon,authenticated,service_role;
create trigger finance_mapping_history_fence before insert or update on public.payment_method_finance_accounts
for each row execute function private.fence_finance_mapping_history_v1();

create function private.record_finance_mapping_history_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if tg_op='DELETE' then
   perform pg_advisory_xact_lock(hashtextextended('tux-finance-mapping:'||old.business_id::text||':'||old.shop_id::text,0));
   update private.finance_payment_mapping_history set valid_to=greatest(clock_timestamp(),valid_from+interval '1 microsecond')
   where business_id=old.business_id and shop_id=old.shop_id and payment_method_id=old.payment_method_id and valid_to is null;
   return old;
 end if;
 if tg_op='UPDATE' then
   if (old.finance_account_id,old.active) is not distinct from (new.finance_account_id,new.active) then return new;end if;
   update private.finance_payment_mapping_history set valid_to=new.updated_at
   where business_id=new.business_id and shop_id=new.shop_id and payment_method_id=new.payment_method_id and valid_to is null;
 end if;
 if new.active then
  insert into private.finance_payment_mapping_history(business_id,shop_id,payment_method_id,finance_account_id,valid_from)
  values(new.business_id,new.shop_id,new.payment_method_id,new.finance_account_id,new.updated_at);
 end if;
 return new;
end $$;
revoke all on function private.record_finance_mapping_history_v1() from public,anon,authenticated,service_role;
create trigger finance_mapping_history_record after insert or update or delete on public.payment_method_finance_accounts
for each row execute function private.record_finance_mapping_history_v1();

create function private.finance_account_at_event_v1(p_business uuid,p_shop uuid,p_method uuid,p_at timestamptz)
returns uuid language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_count bigint; v_account uuid;
begin
 if p_business is null or p_shop is null or p_method is null or p_at is null then return null;end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-finance-mapping:'||p_business::text||':'||p_shop::text,0));
 select count(*),min(h.finance_account_id::text)::uuid into v_count,v_account
 from private.finance_payment_mapping_history h join public.finance_accounts a
 on a.business_id=h.business_id and a.id=h.finance_account_id and (a.shop_id is null or a.shop_id=h.shop_id)
 where h.business_id=p_business and h.shop_id=p_shop and h.payment_method_id=p_method
 and h.valid_from<=p_at and (h.valid_to is null or p_at<h.valid_to);
 -- Do not require today's active flag: the proven past account remains the
 -- account actually credited, and its historical balance remains visible.
 return case when v_count=1 then v_account else null end;
end $$;
revoke all on function private.finance_account_at_event_v1(uuid,uuid,uuid,timestamptz) from public,anon,authenticated,service_role;

create or replace function public.finance_link_payment_method_account_v1(p_actor uuid,p_shop uuid,p_method uuid,p_account uuid,p_version bigint,p_command text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare b uuid; allowed boolean; logic text; account_type text;
begin
 select x.business_id,x.authorized and x.employee_role='OWNER' into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.manage_accounts') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if p_method is null or p_version is null or p_version<0 or nullif(btrim(p_command),'') is null or length(p_command)>160 then return jsonb_build_object('ok',false,'code','finance_input_invalid');end if;
 perform pg_advisory_xact_lock(hashtextextended(b::text||':finance-setup:'||p_command,0));
 if exists(select 1 from private.finance_setup_commands where business_id=b and command_id=p_command) then
  return public.set_payment_method_finance_account_v1(p_actor,p_shop,p_method,p_account,p_version,p_command);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
 perform pg_advisory_xact_lock(hashtextextended('tux-finance-mapping:'||b::text||':'||p_shop::text,0));
 select p.logic_type into logic from public.payment_methods p where p.shop_id=p_shop and p.id=p_method;
 if not found then return jsonb_build_object('ok',false,'code','finance_payment_method_forbidden');end if;
 if p_account is not null then
  select a.account_type into account_type from public.finance_accounts a where a.business_id=b and a.id=p_account and a.active and (a.shop_id is null or a.shop_id=p_shop) for update;
  if not found then return jsonb_build_object('ok',false,'code','finance_account_forbidden');end if;
  if (logic='CASH')<>(account_type='CASH') then return jsonb_build_object('ok',false,'code','finance_payment_account_type_invalid');end if;
  if logic='CASH' and exists(select 1 from public.payment_method_finance_accounts map join public.payment_methods p on p.id=map.payment_method_id and p.shop_id=map.shop_id where map.business_id=b and map.shop_id=p_shop and map.active and p.active and p.logic_type='CASH' and p.id<>p_method and map.finance_account_id<>p_account) then return jsonb_build_object('ok',false,'code','finance_cash_mapping_conflict');end if;
 end if;
 return public.set_payment_method_finance_account_v1(p_actor,p_shop,p_method,p_account,p_version,p_command);
end $$;
revoke all on function public.finance_link_payment_method_account_v1(uuid,uuid,uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function public.finance_link_payment_method_account_v1(uuid,uuid,uuid,uuid,bigint,text) to service_role;


create or replace function private.materialize_finance_sale_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private, extensions
as $$
declare
  v_business_id uuid;
  v_worker_id uuid;
  v_account_id uuid;
  v_payload jsonb;
  v_fingerprint text;
begin
  if new.allocated_minor <= 0 or exists(select 1 from public.orders o where o.id=new.order_id and o.shop_id=new.shop_id and o.delivery_settlement_deferred) then
    return new;
  end if;

  -- The immutable event time determines the account, not synchronization time.
  select bs.business_id,o.operator_worker_id into v_business_id,v_worker_id
  from public.orders o join public.business_shops bs on bs.shop_id=o.shop_id
  where o.id=new.order_id and o.shop_id=new.shop_id;
  v_account_id:=private.finance_account_at_event_v1(v_business_id,new.shop_id,new.payment_method_id,new.created_at);

  if v_account_id is null or v_worker_id is null then
    return new; -- unmapped or historical: reconciliation gap, never inferred
  end if;

  v_payload := jsonb_build_object(
    'sourceKind','PAYMENT',
    'sourceId',new.id,
    'movementType','SALE',
    'shopId',new.shop_id,
    'accountId',v_account_id,
    'allocatedMinor',new.allocated_minor,
    'workerId',v_worker_id
  );
  v_fingerprint := encode(extensions.digest(convert_to(v_payload::text,'UTF8'),'sha256'),'hex');

  insert into public.finance_movements(
    business_id,shop_id,finance_account_id,movement_type,amount_minor,
    command_id,command_effect,request_fingerprint,
    actor_employee_id,actor_worker_id,source_kind,source_id,source_effect
  ) values (
    v_business_id,new.shop_id,v_account_id,'SALE',new.allocated_minor,
    'plan7:payment:'||new.id::text,'PRIMARY',v_fingerprint,
    null,v_worker_id,'PAYMENT',new.id::text,'SALE'
  ) on conflict do nothing;

  return new;
exception when others then
  -- Operational payment capture has priority. Surface unmaterialized payments
  -- in reconciliation reports rather than roll back Operations.
  raise warning 'TUX_FINANCE_SALE_MATERIALIZATION_GAP: %', SQLSTATE;
  return new;
end;
$$;
revoke all on function private.materialize_finance_sale_v1() from public,anon,authenticated,service_role;

-- Capture the first deferred settlement attempt even if its mapping is
-- unresolved. A later Undo/Done cannot opportunistically pick a new account.
create table private.delivery_finance_recognition_attempts (
 payment_id uuid primary key references public.payments(id) on delete restrict,
 recognized_at timestamptz,
 finance_account_id uuid references public.finance_accounts(id) on delete restrict
);
alter table private.delivery_finance_recognition_attempts enable row level security;
revoke all on private.delivery_finance_recognition_attempts from public,anon,authenticated,service_role;
create trigger immutable_delivery_finance_recognition_attempt before update or delete on private.delivery_finance_recognition_attempts
for each row execute function private.prevent_finance_movement_mutation_v1();
create or replace function private.materialize_delivery_settlement_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private,extensions as $$
declare v_payment public.payments%rowtype;v_business uuid;v_account uuid;v_amount bigint;v_last bigint;
 v_prior_count bigint;v_move uuid;v_source text;v_source_id text;v_type text;v_effect text;
begin
 if not new.delivery_settlement_deferred or old.status=new.status or (old.status<>'DONE' and new.status<>'DONE') then return new;end if;
 -- A manual posted refund and a full lifecycle reversal must not both debit the same tender.
 if old.status='DONE' and new.status<>'DONE' and exists(
   select 1 from public.admin_order_refunds r where r.shop_id=new.shop_id and r.order_id=new.id and r.state='POSTED'
 ) then raise exception 'TUX_DELIVERY_SETTLEMENT_REFUND_CONFLICT';end if;
 select bs.business_id into v_business from public.business_shops bs where bs.shop_id=new.shop_id;
 for v_payment in select * from public.payments where shop_id=new.shop_id and order_id=new.id and allocated_minor>0 order by id loop
  select count(*),coalesce(sum(amount_minor),0) into v_prior_count,v_last from private.delivery_payment_settlement_effects where payment_id=v_payment.id;
  v_amount:=case when new.status='DONE' then v_payment.allocated_minor-v_last else -v_last end;
  if v_amount=0 then
    -- A pre-migration DONE without a SALE was unresolved. Undo/redo must not
    -- attribute that earlier receipt to a newly linked account.
    if old.status='DONE' and v_prior_count=0 then
      insert into private.delivery_finance_recognition_attempts(payment_id,recognized_at,finance_account_id)
      values(v_payment.id,old.done_at,null) on conflict do nothing;
    end if;
    continue;
  end if;
  -- Undo/redo must use the exact original account, not today's mapping.
  if v_prior_count>0 then
    select finance_account_id into v_account from private.delivery_payment_settlement_effects where payment_id=v_payment.id order by operational_revision limit 1;
  else
    select finance_account_id into v_account from private.delivery_finance_recognition_attempts where payment_id=v_payment.id;
    if not found then
      v_account:=private.finance_account_at_event_v1(v_business,new.shop_id,v_payment.payment_method_id,new.done_at);
      insert into private.delivery_finance_recognition_attempts(payment_id,recognized_at,finance_account_id)
      values(v_payment.id,new.done_at,v_account);
    end if;
  end if;
  if v_account is null then continue;end if; -- report existing unmapped payment gap, never infer
  v_move:=gen_random_uuid();v_type:=case when v_amount>0 then 'SALE' else 'REFUND' end;
  v_source:=case when v_prior_count=0 and v_amount>0 then 'PAYMENT' else 'DELIVERY_SETTLEMENT' end;
  v_source_id:=case when v_source='PAYMENT' then v_payment.id::text else v_payment.id::text||':'||new.operational_revision::text end;
  v_effect:=case when v_amount>0 then 'SALE' else 'REVERSAL' end;
  insert into public.finance_movements(id,business_id,shop_id,finance_account_id,movement_type,amount_minor,command_id,command_effect,request_fingerprint,
   actor_employee_id,actor_worker_id,source_kind,source_id,source_effect)
  values(v_move,v_business,new.shop_id,v_account,v_type,v_amount,
   'delivery-settlement:'||v_payment.id||':'||new.operational_revision,'PRIMARY',
   encode(extensions.digest(convert_to(jsonb_build_array(new.id,v_payment.id,new.operational_revision,v_amount,v_account)::text,'UTF8'),'sha256'),'hex'),
   null,new.operator_worker_id,v_source,v_source_id,v_effect);
  insert into private.delivery_payment_settlement_effects(payment_id,operational_revision,finance_account_id,finance_movement_id,amount_minor)
   values(v_payment.id,new.operational_revision,v_account,v_move,v_amount);
 end loop;
 return new;
end $$;
revoke all on function private.materialize_delivery_settlement_v2() from public,anon,authenticated,service_role;

-- Reconciliation diagnostic is derived from durable recognized source facts
-- and immutable effects, so already-ACKed legacy gaps and future exceptions
-- are visible. No migration inserts/backdates money or changes closed counts.
create function private.finance_unresolved_effects_v1(p_business uuid,p_shop uuid)
returns jsonb language sql stable set search_path=pg_catalog,public,private as $$
with payment_gaps as (
 select count(*) n,coalesce(sum(p.allocated_minor::numeric),0) minor
 from private.recognized_order_payments_v2 p where p.shop_id=p_shop and p.allocated_minor>0 and not exists(
  select 1 from public.finance_movements f where f.business_id=p_business and f.shop_id=p_shop and f.source_kind='PAYMENT' and f.source_id=p.id::text and f.source_effect='SALE' and f.movement_type='SALE')
),refund_gaps as (
 select count(*) n,coalesce(sum(r.amount_minor::numeric),0) minor
 from public.admin_order_refunds r where r.business_id=p_business and r.shop_id=p_shop and r.state='POSTED' and r.amount_minor>0 and not exists(
  select 1 from public.finance_movements f where f.business_id=p_business and f.shop_id=p_shop and f.source_kind='ADMIN_ORDER_REFUND' and f.source_id=r.id::text and f.source_effect='REFUND' and f.movement_type='REFUND')
)
select jsonb_build_object('paymentCount',p.n,'paymentMinor',case when p.minor<=9007199254740991 then p.minor else null end,
 'refundCount',r.n,'refundMinor',case when r.minor<=9007199254740991 then r.minor else null end) from payment_gaps p cross join refund_gaps r;
$$;
revoke all on function private.finance_unresolved_effects_v1(uuid,uuid) from public,anon,authenticated,service_role;
alter function public.finance_workspace_v1(uuid,uuid) set schema private;
alter function private.finance_workspace_v1(uuid,uuid) rename to finance_workspace_pre_mapping_history_v1;
revoke all on function private.finance_workspace_pre_mapping_history_v1(uuid,uuid) from public,anon,authenticated,service_role;
create function public.finance_workspace_v1(p_actor_employee_id uuid,p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_result jsonb; v_business uuid; v_gaps jsonb;
begin
 v_result:=private.finance_workspace_pre_mapping_history_v1(p_actor_employee_id,p_shop_id);
 if v_result->>'ok' is distinct from 'true' then return v_result;end if;
 select a.business_id into v_business from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'finance.view') a where a.authorized;
 if v_business is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 v_gaps:=private.finance_unresolved_effects_v1(v_business,p_shop_id);
 if v_result->>'setupState'='READY' and ((v_gaps->>'paymentCount')::bigint+(v_gaps->>'refundCount')::bigint)>0 then
  v_result:=v_result||jsonb_build_object('setupState','NEEDS_ATTENTION');
 end if;
 return v_result||jsonb_build_object('unresolvedFinanceEffects',v_gaps);
end $$;
revoke all on function public.finance_workspace_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.finance_workspace_v1(uuid,uuid) to service_role;

-- One shop fence prevents split-tender A/B versus owner B-to-A deadlocks.
create or replace function public.finance_create_payment_method_v1(p_actor uuid,p_shop uuid,p_name text,p_logic text,p_account_type text,p_account uuid,p_command text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare b uuid; allowed boolean; fingerprint text; receipt private.finance_setup_commands%rowtype;
 a uuid:=p_account; method_id uuid; version bigint; sort_order integer; result jsonb; failure text;
 previous_snapshot public.operations_configuration_snapshots%rowtype; published_settings jsonb; new_method jsonb; bundle jsonb; next_version integer;
begin
 select x.business_id,x.authorized and x.employee_role='OWNER' into b,allowed from public.resolve_admin_authorization_v1(p_actor,p_shop,'finance.manage_accounts') x;
 if not coalesce(allowed,false) then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if nullif(btrim(p_name),'') is null or length(p_name)>120 or p_logic is null or p_logic not in ('CASH','CARD','DIGITAL','OTHER') or p_account_type is null or p_account_type not in ('CASH','BANK','WALLET','PENDING_SETTLEMENT') or (p_logic='CASH')<>(p_account_type='CASH') or nullif(btrim(p_command),'') is null or length(p_command)>120 then return jsonb_build_object('ok',false,'code','finance_input_invalid');end if;
 fingerprint:=encode(extensions.digest(convert_to(jsonb_build_array('payment-method',p_actor,p_shop,btrim(p_name),p_logic,p_account_type,p_account)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(b::text||':finance-setup:'||p_command,0));
 select * into receipt from private.finance_setup_commands where business_id=b and command_id=p_command;
 if found then if receipt.request_fingerprint<>fingerprint then return jsonb_build_object('ok',false,'code','finance_command_conflict');end if;return receipt.result||jsonb_build_object('replayed',true);end if;
 perform pg_advisory_xact_lock(hashtextextended('tux-admin-catalog:'||p_shop::text,0));
 perform pg_advisory_xact_lock(hashtextextended('tux-finance-mapping:'||b::text||':'||p_shop::text,0));
 if exists(select 1 from public.payment_methods p where p.shop_id=p_shop and lower(btrim(p.display_name))=lower(btrim(p_name))) then return jsonb_build_object('ok',false,'code','payment_method_name_conflict');end if;
 if a is not null then
  perform 1 from public.finance_accounts f where f.id=a and f.business_id=b and (f.shop_id is null or f.shop_id=p_shop) and f.active and f.account_type=p_account_type for update;
  if not found then return jsonb_build_object('ok',false,'code','finance_account_forbidden');end if;
 elsif exists(select 1 from public.finance_accounts f where f.business_id=b and (f.shop_id is null or f.shop_id=p_shop) and lower(btrim(f.name))=lower(btrim(p_name))) then
  return jsonb_build_object('ok',false,'code','finance_account_name_conflict');
 end if;
 -- A single canonical cash account is needed for drawer facts; do not generate competing drawers.
 if p_logic='CASH' and exists(select 1 from public.payment_method_finance_accounts map join public.payment_methods p on p.id=map.payment_method_id and p.shop_id=map.shop_id where map.business_id=b and map.shop_id=p_shop and map.active and p.active and p.logic_type='CASH' and map.finance_account_id is distinct from a) then return jsonb_build_object('ok',false,'code','finance_cash_mapping_conflict');end if;
 select coalesce(max(settings_version),0) into version from public.shop_settings_versions where shop_id=p_shop;
 select coalesce(max(p.sort_order),0)+1 into sort_order from public.payment_methods p where p.shop_id=p_shop;
 begin
  result:=public.create_admin_payment_method_v2(p_actor,p_shop,btrim(p_name),p_logic,true,sort_order,'POS',false,false,true,version,'finance-method:'||p_command);
  if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
  method_id:=(result->>'paymentMethodId')::uuid;
  if a is null then
   result:=public.create_finance_account_v1(p_actor,p_shop,p_shop,p_account_type,btrim(p_name),0,'finance-account:'||p_command);
   if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
   a:=(result->>'accountId')::uuid;
  end if;
  result:=public.set_payment_method_finance_account_v1(p_actor,p_shop,method_id,a,0,'finance-map:'||p_command);
  if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
  select * into previous_snapshot from public.operations_configuration_snapshots where shop_id=p_shop order by version desc limit 1 for update;
  if not found then
   -- Initial publication when there is no previous device configuration to preserve.
   result:=public.publish_shop_settings_v1(p_actor,p_shop,version);
   if result->>'ok'<>'true' then failure:=result->>'code';raise exception 'finance_atomic_action' using errcode='P0002';end if;
  else
   -- Publish only this new tender, not unrelated unpublished catalog/settings changes.
   select settings_json into published_settings from public.shop_settings_versions where shop_id=p_shop order by settings_version desc limit 1;
   if published_settings is null then
    published_settings:=private.build_effective_shop_settings_payload_v1(b,p_shop,version+1);
    published_settings:=published_settings||jsonb_strip_nulls(jsonb_build_object('settings',previous_snapshot.bundle_json#>'{snapshot,settings}',
      'orderTypes',previous_snapshot.bundle_json#>'{snapshot,orderTypes}','paymentMethods',previous_snapshot.bundle_json#>'{snapshot,paymentMethods}',
      'deliveryZones',previous_snapshot.bundle_json#>'{snapshot,deliveryZones}','reasonCodes',previous_snapshot.bundle_json#>'{snapshot,reasonCodes}'));
   end if;
   select item into new_method from jsonb_array_elements(private.build_effective_shop_settings_payload_v1(b,p_shop,version+1)->'paymentMethods') item where item->>'id'=method_id::text;
   if new_method is null then failure:='finance_method_publish_invalid';raise exception 'finance_atomic_action' using errcode='P0002';end if;
   published_settings:=jsonb_set(jsonb_set(published_settings,'{settings,version}',to_jsonb(version+1),true),'{paymentMethods}',coalesce(published_settings->'paymentMethods','[]')||jsonb_build_array(new_method),true);
   next_version:=previous_snapshot.version+1;
   bundle:=jsonb_set(jsonb_set(jsonb_set(jsonb_set(previous_snapshot.bundle_json,'{snapshot,version}',to_jsonb(next_version),true),'{snapshot,updatedAt}',to_jsonb(now()),true),'{snapshot,settings,version}',to_jsonb(version+1),true),'{snapshot,paymentMethods}',coalesce(previous_snapshot.bundle_json#>'{snapshot,paymentMethods}','[]')||jsonb_build_array(new_method),true);
   insert into public.operations_configuration_snapshots(shop_id,version,bundle_json,published_at,published_by_auth_user_id) values(p_shop,next_version,bundle,now(),null) returning bundle_json into bundle;
   insert into public.shop_settings_versions(business_id,shop_id,settings_version,operations_configuration_version,settings_json,bundle_json,published_by_employee_id,published_at) values(b,p_shop,version+1,next_version,published_settings,bundle,p_actor,now());
   result:=jsonb_build_object('ok',true,'operationsConfigurationVersion',next_version);
  end if;
  result:=jsonb_build_object('ok',true,'replayed',false,'accountId',a,'paymentMethodId',method_id,'operationsConfigurationVersion',result->'operationsConfigurationVersion');
  insert into private.finance_setup_commands(business_id,command_id,request_fingerprint,result) values(b,p_command,fingerprint,result);
 exception when no_data_found then return jsonb_build_object('ok',false,'code',coalesce(failure,'finance_command_failed'));end;
 return result;
end $$;
revoke all on function public.finance_create_payment_method_v1(uuid,uuid,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.finance_create_payment_method_v1(uuid,uuid,text,text,text,uuid,text) to service_role;

commit;
