-- Authoritative End Day checks, serialized with all ordinary Operations
-- financial events and purchase writes. No change to already accepted receipts.
-- Same established per-shop lock as business-day transitions/direct purchases.
create function private.lock_tux_business_day_financial_write_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_shop uuid;
begin
  if tg_op='DELETE' then v_shop:=old.shop_id; else v_shop:=new.shop_id; end if;
  perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||v_shop::text,0));
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.lock_tux_business_day_financial_write_v1() from public,anon,authenticated,service_role;

-- Admin and other trusted financial writers that don't use Operations ingest
-- must take the same lock. Row updates can contend, but PostgreSQL aborts a
-- deadlock transaction rather than accepting a partially checked close.
do $triggers$
declare t text;
begin
  foreach t in array array['orders','payments','expenses','admin_order_refunds',
    'payment_methods','reconciliations','reconciliation_lines','cashier_reconciliations']
  loop
    execute format('create trigger tux_day_financial_write_lock before insert or update or delete on public.%I for each row execute function private.lock_tux_business_day_financial_write_v1()',t);
  end loop;
end
$triggers$;

create function private.assert_tux_business_day_financial_snapshot_v1(p_shop uuid,p_day uuid)
returns void language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_reconciliation uuid;
  v_cash_methods bigint;
  v_cash_expenses numeric;
  v_purchase_cash numeric;
  v_method_count bigint;
  v_line_count bigint;
begin
  -- PostgREST runs read committed transactions. A repeatable-read caller
  -- could otherwise retain a pre-lock snapshot while a writer commits.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:unsupported_isolation';
  end if;
  -- The caller is already inside the receipt's write transaction.
  perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop::text,0));
  if not exists(select 1 from public.business_days where shop_id=p_shop and id=p_day) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:missing_day';
  end if;
  if exists(select 1 from public.orders where shop_id=p_shop and business_day_id=p_day and status='ACTIVE') then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:active_orders';
  end if;
  -- The local End Day contract does not represent Admin partial refunds or
  -- separate Admin cashier counts. Don't silently reconcile gross amounts.
  if exists(select 1 from public.admin_order_refunds r join public.orders o
    on o.id=r.order_id and o.shop_id=r.shop_id where r.shop_id=p_shop
    and o.business_day_id=p_day and r.state='POSTED')
    or exists(select 1 from public.cashier_reconciliations where shop_id=p_shop and business_day_id=p_day) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:unsupported_financial_history';
  end if;
  select id into v_reconciliation from public.reconciliations
    where shop_id=p_shop and business_day_id=p_day;
  -- Legacy empty-day closes are financially harmless; preserve compatibility.
  -- Any recorded order/expense/purchase history requires an actual count.
  if v_reconciliation is null then
    if not exists(select 1 from public.orders where shop_id=p_shop and business_day_id=p_day)
      and not exists(select 1 from public.expenses where shop_id=p_shop and business_day_id=p_day)
      and not exists(select 1 from private.direct_purchase_payments a join private.direct_purchases p
        on p.id=a.purchase_id where p.shop_id=p_shop and a.business_day_id=p_day) then return; end if;
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:missing_reconciliation';
  end if;
  -- Gross DONE totals are safe only if all allocated payments are present.
  if exists(select 1 from public.orders o where o.shop_id=p_shop and o.business_day_id=p_day
    and o.status='DONE' and o.total_minor::numeric is distinct from
      (select coalesce(sum(p.allocated_minor),0) from public.payments p
       where p.shop_id=p_shop and p.order_id=o.id)) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:payment_total';
  end if;
  -- A method deactivated/changed after a sale must not disappear from counting.
  if exists(select 1 from public.payments p join public.orders o
    on o.id=p.order_id and o.shop_id=p.shop_id
    left join public.payment_methods m on m.id=p.payment_method_id and m.shop_id=p.shop_id
    where o.shop_id=p_shop and o.business_day_id=p_day and o.status='DONE'
      and (m.id is null or m.logic_type is distinct from p.logic_type_snapshot or
        ((not m.requires_reconciliation or not m.active) and m.logic_type in ('CASH','DIGITAL','CARD')))) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:changed_payment_method';
  end if;
  select coalesce(sum(amount_minor),0) into v_cash_expenses from public.expenses
    where shop_id=p_shop and business_day_id=p_day and kind='MANUAL'
      and paid_from='CASH' and deleted_at is null;
  select coalesce(sum(a.amount_minor),0) into v_purchase_cash
    from private.direct_purchase_payments a join private.direct_purchases p on p.id=a.purchase_id
    where a.business_day_id=p_day and p.shop_id=p_shop and a.paid_from='CASH';
  select count(*),count(*) filter(where logic_type='CASH') into v_method_count,v_cash_methods
    from public.payment_methods where shop_id=p_shop and active and requires_reconciliation
      and logic_type in ('CASH','DIGITAL','CARD');
  select count(*) into v_line_count from public.reconciliation_lines
    where shop_id=p_shop and reconciliation_id=v_reconciliation;
  if v_method_count=0 or v_line_count<>v_method_count or
     ((v_cash_expenses+v_purchase_cash)<>0 and v_cash_methods<>1) then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:reconciliation_method_set';
  end if;
  -- Same projection as domain calculateEndDayFinancialProjection; every
  -- current required method must have exactly one line with matching expected.
  if exists(
    select 1 from public.payment_methods m
    left join public.reconciliation_lines l on l.payment_method_id=m.id
      and l.shop_id=p_shop and l.reconciliation_id=v_reconciliation
    where m.shop_id=p_shop and m.active and m.requires_reconciliation
      and m.logic_type in ('CASH','DIGITAL','CARD')
      and (l.payment_method_id is null or l.logic_type_snapshot<>m.logic_type
        or l.actual_minor<0 or l.difference_minor<>l.actual_minor-l.expected_minor
        or l.expected_minor::numeric is distinct from
          (select coalesce(sum(p.allocated_minor),0)
             from public.payments p join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
             where p.shop_id=p_shop and o.business_day_id=p_day and o.status='DONE'
               and p.payment_method_id=m.id)
          -case when m.logic_type='CASH' then v_cash_expenses+v_purchase_cash else 0 end)
  ) then raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:expected_amount'; end if;
end $$;
revoke all on function private.assert_tux_business_day_financial_snapshot_v1(uuid,uuid) from public,anon,authenticated,service_role;

create function private.guard_tux_business_day_financial_receipt_v1()
returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_day uuid;
begin
  if new.event_type not in ('RECONCILIATION_RECORDED','BUSINESS_DAY_CLOSED') then return new; end if;
  v_day:=(new.envelope_json->>'businessDayId')::uuid;
  -- Receipt insertion is after all materialization mutations and in the
  -- same transaction. An exception rolls back every mutation and receipt.
  perform private.assert_tux_business_day_financial_snapshot_v1(new.shop_id,v_day);
  return new;
end $$;
revoke all on function private.guard_tux_business_day_financial_receipt_v1() from public,anon,authenticated,service_role;
create trigger zz_tux_day_financial_receipt_guard before insert on public.operations_sync_event_receipts
for each row execute function private.guard_tux_business_day_financial_receipt_v1();

-- Exact existing ingestion implementation retained; only shop-lock acquisition
-- and closed-day rejection for new financial events are added below.
create function private.ingest_tux_operations_materialization_with_day_fence_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_sha256 text,
  p_plan jsonb,
  p_authorized_owner_review boolean
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $operations_materialization$
declare
  v_event_id uuid;
  v_shop_id uuid;
  v_idempotency_key text;
  v_event_type text;
  v_payload_version integer;
  v_order_id uuid;
  v_existing public.operations_sync_event_receipts%rowtype;
  v_mutation jsonb;
  v_inventory_item_id uuid;
begin
  if jsonb_typeof(p_envelope) <> 'object' or jsonb_typeof(p_plan) <> 'object' then
    raise exception 'TUX_SYNC_PROTOCOL_INVALID';
  end if;

  v_event_id := (p_envelope ->> 'eventId')::uuid;
  v_shop_id := (p_envelope ->> 'shopId')::uuid;
  v_idempotency_key := p_envelope ->> 'idempotencyKey';
  v_event_type := p_envelope ->> 'eventType';
  v_payload_version := (p_envelope ->> 'payloadVersion')::integer;

  if v_payload_version <> 1
     or v_idempotency_key is null
     or btrim(v_idempotency_key) = ''
     or length(coalesce(p_payload_sha256, '')) <> 64 then
    raise exception 'TUX_SYNC_PROTOCOL_INVALID';
  end if;

  if p_plan ->> 'eventId' <> v_event_id::text
     or p_plan ->> 'shopId' <> v_shop_id::text
     or p_plan ->> 'idempotencyKey' <> v_idempotency_key
     or p_plan ->> 'eventType' <> v_event_type then
    raise exception 'TUX_SYNC_PLAN_IDENTITY_MISMATCH';
  end if;

  if not exists (
    select 1
    from public.shop_memberships membership
    join public.devices device
      on device.shop_id = membership.shop_id
     and device.auth_user_id = membership.auth_user_id
    where membership.shop_id = v_shop_id
      and membership.auth_user_id = p_auth_user_id
      and membership.role = 'OPERATIONS_DEVICE'
      and membership.active
      and device.id = p_device_id
      and device.auth_user_id = p_auth_user_id
      and device.active
  ) then
    raise exception 'TUX_DEVICE_NOT_AUTHORIZED';
  end if;

  -- This lock precedes both aggregate and row locks. Finance writers and
  -- purchase commands take the same key; the close guard sees a serial view.
  perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||v_shop_id::text,0));

  perform pg_advisory_xact_lock(
    hashtextextended('receipt:' || v_shop_id::text || ':' || v_event_id::text, 0)
  );
  perform pg_advisory_xact_lock(
    hashtextextended(
      'aggregate:' || v_shop_id::text || ':' || coalesce(p_envelope ->> 'aggregateType', '') || ':' ||
      coalesce(p_envelope ->> 'aggregateId', ''),
      0
    )
  );

  select * into v_existing
  from public.operations_sync_event_receipts
  where event_id = v_event_id
     or (shop_id = v_shop_id and idempotency_key = v_idempotency_key)
  order by case when event_id = v_event_id then 0 else 1 end
  limit 1;

  if found then
    if v_existing.event_id = v_event_id
       and v_existing.shop_id = v_shop_id
       and v_existing.idempotency_key = v_idempotency_key
       and v_existing.event_type = v_event_type
       and v_existing.payload_version = v_payload_version
       and v_existing.payload_sha256 = p_payload_sha256 then
      return 'REPLAY';
    end if;
    raise exception 'TUX_PROTOCOL_CONFLICT';
  end if;

  -- Receipt replay above is the only allowed replay of an already accepted
  -- ORDER_PLACED fact. The aggregate lock is held, so another delivery with
  -- a fresh eventId/idempotencyKey cannot rewrite order items or debit stock
  -- a second time. Existing imported records with no receipt are fenced too.
  if v_event_type = 'ORDER_PLACED' then
    v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    if v_order_id is null or p_envelope->>'aggregateType' is distinct from 'ORDER'
       or p_envelope->>'aggregateId' is distinct from v_order_id::text then
      raise exception 'TUX_SYNC_PLAN_IDENTITY_MISMATCH';
    end if;
    -- Imported/legacy Orders without receipts are not safe to overwrite either.
    -- Do not synthesize a receipt without proving complete immutable equivalence.
    if exists (select 1 from public.orders o where o.id = v_order_id) or exists (
      select 1 from public.operations_sync_event_receipts receipt
      where receipt.shop_id = v_shop_id
        and receipt.event_type = 'ORDER_PLACED'
        and receipt.envelope_json #>> '{payload,order,id}' = v_order_id::text
    ) then
      raise exception 'TUX_PROTOCOL_CONFLICT';
    end if;
  end if;

  if jsonb_typeof(p_plan -> 'mutations') <> 'array' then
    raise exception 'TUX_SYNC_PLAN_INVALID';
  end if;

  if v_event_type in (
    'ORDER_DISPATCHED',
    'ORDER_MARKED_DONE',
    'ORDER_DONE_UNDONE',
    'ORDER_CANCELLED',
    'DELIVERY_RETURNED'
  ) then
    perform private.assert_order_transition_precondition_v1(
      v_shop_id,
      p_envelope
    );
    perform private.assert_delivery_transition_v2(v_shop_id,p_envelope,p_plan);
  end if;

  -- A delayed financial fact must not silently change a closed day's
  -- reconciliation. Exact accepted event retries above remain replayable.
  -- Preserve existing identity/revision preconditions before this fence.
  -- Owner-reviewed late adjustments use their separate canonical workflow.
  if not p_authorized_owner_review and v_event_type in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_MARKED_DONE',
       'ORDER_DONE_UNDONE','ORDER_CANCELLED','DELIVERY_RETURNED',
       'EXPENSE_CREATED','EXPENSE_EDITED','EXPENSE_DELETED','RECONCILIATION_RECORDED')
     and exists(select 1 from public.business_days bd
       where bd.shop_id=v_shop_id and bd.id=(p_envelope->>'businessDayId')::uuid and bd.status='CLOSED') then
    raise exception 'TUX_BUSINESS_DAY_FINANCIAL_SNAPSHOT_MISMATCH:day_already_closed';
  end if;

  if v_event_type = 'ORDER_PLACED' then perform private.assert_pos_delivery_fee_v2(v_shop_id,p_envelope);end if;

  if v_event_type in ('ORDER_MARKED_DONE', 'ORDER_CANCELLED', 'DELIVERY_RETURNED') then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_terminal_inventory_set_v1(
      v_shop_id,
      v_order_id,
      v_event_type,
      p_envelope
    );
  end if;

  if v_event_type = 'ORDER_DONE_UNDONE' then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_inventory_undo_reversal_set_v1(
      v_shop_id,
      v_order_id,
      p_envelope
    );
  end if;

  if v_event_type = 'ORDER_CANCELLED'
     and p_envelope #>> '{payload,transition,foodPrepared}' = 'false'
     and p_envelope #>> '{payload,transition,stockRestored}' = 'true' then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_inventory_cancel_restock_set_v1(
      v_shop_id,
      v_order_id,
      p_envelope
    );
  end if;

  for v_inventory_item_id in
    select distinct
      (mutation.value #>> '{row,inventory_item_id}')::uuid as inventory_item_id
    from jsonb_array_elements(p_plan -> 'mutations') mutation(value)
    where mutation.value ->> 'table' = 'inventory_movements'
      and mutation.value #>> '{row,inventory_item_id}' is not null
    order by inventory_item_id
  loop
    perform pg_advisory_xact_lock(
      hashtextextended(
        'tux-inventory:' || v_shop_id::text || ':' || v_inventory_item_id::text,
        0
      )
    );
  end loop;

  for v_mutation in select value from jsonb_array_elements(p_plan -> 'mutations') loop
    if v_mutation -> 'row' ? 'shop_id'
       and v_mutation #>> '{row,shop_id}' <> v_shop_id::text then
      raise exception 'TUX_SYNC_MUTATION_SHOP_MISMATCH';
    end if;
    perform private.assert_tux_online_order_materialization_origin(
      p_device_id,
      v_shop_id,
      v_mutation
    );
    perform private.apply_tux_remote_mutation(v_mutation);
  end loop;

  if v_event_type = 'ORDER_PLACED' then
    perform private.assert_operations_placement_inventory_requirements_v1(
      v_shop_id,
      p_envelope
    );
  end if;

  if v_event_type in ('ORDER_MARKED_DONE', 'ORDER_CANCELLED', 'DELIVERY_RETURNED') then
    begin
      v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    exception when others then
      raise exception 'TUX_SYNC_PROTOCOL_INVALID';
    end;
    perform private.assert_order_inventory_reservations_settled_v1(
      v_shop_id,
      v_order_id
    );
  end if;

  insert into public.operations_sync_event_receipts(
    event_id,
    shop_id,
    idempotency_key,
    event_type,
    payload_version,
    payload_sha256,
    envelope_json
  ) values (
    v_event_id,
    v_shop_id,
    v_idempotency_key,
    v_event_type,
    v_payload_version,
    p_payload_sha256,
    p_envelope
  );

  update public.devices
     set last_seen_at = now()
   where id = p_device_id and shop_id = v_shop_id and auth_user_id = p_auth_user_id;

  return 'APPLIED';
end;
$operations_materialization$;

revoke all on function private.ingest_tux_operations_materialization_with_day_fence_v1(uuid,uuid,jsonb,text,jsonb,boolean)
  from public,anon,authenticated,service_role;

create or replace function public.ingest_tux_operations_materialization_v1(
  p_auth_user_id uuid,p_device_id uuid,p_envelope jsonb,p_payload_sha256 text,p_plan jsonb
) returns text language sql security definer set search_path=pg_catalog,public,private as $$
  select private.ingest_tux_operations_materialization_with_day_fence_v1(
    p_auth_user_id,p_device_id,p_envelope,p_payload_sha256,p_plan,false)
$$;
revoke all on function public.ingest_tux_operations_materialization_v1(uuid,uuid,jsonb,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.ingest_tux_operations_materialization_v1(uuid,uuid,jsonb,text,jsonb)
  to service_role;

-- Preserve the existing Owner-only late-sale decision path. The permission,
-- evidence/command identity, physical count, immutable prior reconciliation
-- and explicit adjustment checks remain unchanged. No caller-supplied flag
-- can access this path through the public Operations ingestion RPC.
create or replace function public.resolve_admin_offline_conflict_v1(p_actor_employee_id uuid,p_shop_id uuid,p_conflict_id uuid,p_command_id uuid,p_decision text,p_note text,p_count_allocations jsonb default '[]'::jsonb,p_expected_local_revision bigint default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare b uuid:=private.offline_conflict_owner_v1(p_actor_employee_id,p_shop_id); c private.operations_offline_conflicts%rowtype;
 prior private.operations_offline_conflicts%rowtype; canonical public.orders%rowtype; d public.business_days%rowtype; f private.operations_offline_conflict_events%rowtype; req record; candidate record; x jsonb;
 review_note text:=btrim(coalesce(p_note,'')); fp text; canonical_projection jsonb; canonical_event public.order_status_events%rowtype; amount bigint; compensation uuid; result text; payments uuid[]; recognition_total bigint; snapshot jsonb; rec_id uuid; rec_snapshot jsonb;
begin
 if b is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 if length(review_note) not between 1 and 500 then return jsonb_build_object('ok',false,'code','invalid_resolution_note');end if;
 if p_command_id is null or p_decision is null or p_decision not in ('CONFIRM_LOCAL_SALE','CONFIRM_LOCAL_SALE_FROM_COUNT','CONFIRM_CANONICAL') then return jsonb_build_object('ok',false,'code','decision_not_available');end if;
 if jsonb_typeof(p_count_allocations) is distinct from 'array' then return jsonb_build_object('ok',false,'code','invalid_count_allocation');end if;
 fp:=encode(extensions.digest(convert_to(jsonb_build_array(p_conflict_id,p_decision,review_note,p_count_allocations,p_expected_local_revision)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('offline-resolution-command:'||p_shop_id::text||':'||p_command_id::text,0));
 select * into prior from private.operations_offline_conflicts where shop_id=p_shop_id and command_id=p_command_id;
 if found then
  if prior.command_fingerprint=fp and prior.owner_employee_id=p_actor_employee_id then return jsonb_build_object('ok',true,'conflictId',prior.id,'idempotentReplay',true);end if;
  return jsonb_build_object('ok',false,'code','command_id_conflict');
 end if;
 select * into c from private.operations_offline_conflicts where id=p_conflict_id and shop_id=p_shop_id for update;
 if not found then return jsonb_build_object('ok',false,'code','conflict_not_found');end if;
 if c.status='RESOLVED' then return jsonb_build_object('ok',false,'code','conflict_already_resolved');end if;
 if c.status<>'UNRESOLVED' then return jsonb_build_object('ok',false,'code','evidence_not_ready');end if;
 if p_expected_local_revision is null or p_expected_local_revision is distinct from c.local_revision then return jsonb_build_object('ok',false,'code','evidence_changed');end if;
 -- Ordinary receiver now takes the day lock before receipt/order/item locks.
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop_id::text,0));
 for f in select * from private.operations_offline_conflict_events where conflict_id=c.id order by event_id loop
  perform pg_advisory_xact_lock(hashtextextended('receipt:'||p_shop_id::text||':'||f.event_id::text,0));
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('aggregate:'||p_shop_id::text||':ORDER:'||c.order_id::text,0));
 select * into canonical from public.orders where id=c.order_id and shop_id=p_shop_id for update;
 if p_decision='CONFIRM_CANONICAL' then
  if c.kind<>'LIFECYCLE_CONFLICT' or canonical.id is null or jsonb_array_length(p_count_allocations)<>0
  or exists(select 1 from private.operations_offline_conflict_events evidence_row where evidence_row.conflict_id=c.id and evidence_row.envelope#>'{payload,deliveryFailedExpense}' is not null and evidence_row.envelope#>'{payload,deliveryFailedExpense}'<>'null'::jsonb) then return jsonb_build_object('ok',false,'code','decision_not_available');end if;
  if canonical.status is distinct from c.canonical_status or canonical.operational_revision is distinct from c.canonical_revision then return jsonb_build_object('ok',false,'code','canonical_state_changed');end if;
  if exists(select 1 from private.operations_offline_conflict_events evidence_row
      cross join lateral jsonb_array_elements(coalesce(evidence_row.envelope#>'{payload,inventoryMovements}','[]'::jsonb)) original
      join public.inventory_movements m on m.id=(original->>'id')::uuid
      where evidence_row.conflict_id=c.id and not coalesce(private.offline_conflict_movement_matches_v1(m,original,c.shop_id,c.order_id),false)) then
    return jsonb_build_object('ok',false,'code','canonical_state_changed');
  end if;
  select * into canonical_event from public.order_status_events
  where shop_id=p_shop_id and order_id=c.order_id and operational_revision=canonical.operational_revision order by created_at desc,id desc limit 1;
  if not found then return jsonb_build_object('ok',false,'code','reconciliation_required');end if;
  canonical_projection:=jsonb_build_object('status',canonical.status,'revision',canonical.operational_revision,'dispatchedAt',canonical.dispatched_at,'doneAt',canonical.done_at,
  'cancellation',case when canonical.status='CANCELLED' then jsonb_build_object('at',canonical.cancelled_at,'workerId',canonical.cancelled_by_worker_id,'workerName',coalesce(canonical.cancelled_by_worker_name_snapshot,'Admin'),
  'adminEmployeeId',canonical.cancelled_by_admin_employee_id,'foodPrepared',canonical.cancellation_food_prepared,'stockRestored',canonical.cancellation_stock_restored,'reason',canonical.cancellation_reason,'note',canonical_event.note) else null end,
  'returned',case when canonical.status='RETURNED' then jsonb_build_object('at',canonical.returned_at,'workerId',canonical.returned_by_worker_id,'workerName',canonical.returned_by_worker_name_snapshot,'reason',canonical.return_reason,'note',canonical_event.note) else null end);

 else
  if c.kind<>'STOCK_SHORTAGE' or c.local_status<>'DONE' or canonical.id is not null
  or exists(select 1 from private.operations_offline_conflict_events e where e.conflict_id=c.id and e.envelope->>'eventType' not in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_MARKED_DONE'))
  then return jsonb_build_object('ok',false,'code','decision_not_available');end if;
  if not private.offline_conflict_device_v1(c.auth_user_id,c.device_id,p_shop_id) then return jsonb_build_object('ok',false,'code','canonical_state_changed');end if;
  for req in select * from private.offline_conflict_requirements_v1(c.id) order by item_id loop
   perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||p_shop_id::text||':'||req.item_id::text,0));
  end loop;
  select * into d from public.business_days where id=c.business_day_id and shop_id=p_shop_id for update;
  if not found then return jsonb_build_object('ok',false,'code','reconciliation_required');end if;
  if d.status='CLOSED' then
   select r.id,jsonb_build_object('reconciliation',to_jsonb(r),'lines',(select coalesce(jsonb_agg(to_jsonb(l) order by l.payment_method_id),'[]'::jsonb) from public.reconciliation_lines l where l.reconciliation_id=r.id)) into rec_id,rec_snapshot
   from public.reconciliations r where r.business_day_id=d.id and r.shop_id=p_shop_id;
   select z.snapshot into snapshot from public.end_day_financial_snapshots z where z.business_day_id=d.id and z.shop_id=p_shop_id;
   if rec_id is null then return jsonb_build_object('ok',false,'code','reconciliation_required');end if;
  end if;
  begin
   if p_decision='CONFIRM_LOCAL_SALE_FROM_COUNT' then
    if jsonb_array_length(p_count_allocations)=0 or jsonb_array_length(p_count_allocations)>100 or exists(select 1 from jsonb_array_elements(p_count_allocations) a group by a->>'movementId' having count(*)>1)
    then raise exception 'invalid_count_allocation';end if;
    for x in select value from jsonb_array_elements(p_count_allocations) loop
     amount:=(x->>'quantityMicros')::bigint;
     if amount is null or amount<=0 then raise exception 'invalid_count_allocation';end if;
     select * into candidate from private.offline_conflict_count_candidates_v1(c.id) k where k.movement_id=(x->>'movementId')::uuid;
     if not found or amount>candidate.remaining_micros then raise exception 'count_allocation_conflict';end if;
     compensation:=gen_random_uuid();
     insert into public.inventory_movements(id,shop_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,admin_employee_id,source_kind,command_id,idempotency_key,compensates_movement_id,note,created_at)
     values(compensation,p_shop_id,candidate.item_id,'ADMIN_ADJUSTMENT',amount,0,p_actor_employee_id,'ADMIN',p_command_id::text,'offline-count-reclassify:'||c.id::text||':'||candidate.movement_id::text,candidate.movement_id,review_note,now());
     insert into private.operations_offline_count_allocations values(c.id,candidate.movement_id,compensation,amount);
    end loop;
    if exists(select 1 from private.offline_conflict_requirements_v1(c.id) q where q.required_micros is distinct from
     (select sum(a.quantity_micros)::bigint from private.operations_offline_count_allocations a join public.inventory_movements i on i.id=a.original_movement_id where a.conflict_id=c.id and i.inventory_item_id=q.item_id))
    then raise exception 'invalid_count_allocation';end if;
   elsif jsonb_array_length(p_count_allocations)<>0 then raise exception 'invalid_count_allocation';end if;
   for f in select * from private.operations_offline_conflict_events where conflict_id=c.id order by revision loop
    result:=private.ingest_tux_operations_materialization_with_day_fence_v1(c.auth_user_id,c.device_id,f.envelope,f.payload_hash,f.plan,true);
    if result not in ('APPLIED','REPLAY') then raise exception 'canonical_state_changed';end if;
   end loop;
   select * into canonical from public.orders where id=c.order_id and shop_id=p_shop_id;
   if canonical.status<>'DONE' or canonical.total_minor is distinct from c.total_minor then raise exception 'canonical_state_changed';end if;
   select coalesce(array_agg(fm.id order by fm.id),'{}'::uuid[]),coalesce(sum(fm.amount_minor),0) into payments,recognition_total
   from public.finance_movements fm join public.payments p on p.shop_id=fm.shop_id and p.id::text=fm.source_id and fm.source_kind='PAYMENT' and fm.source_effect='SALE'
   where p.shop_id=p_shop_id and p.order_id=c.order_id;
   if recognition_total is distinct from canonical.total_minor then raise exception 'payment_mapping_required';end if;
   if d.status='CLOSED' then
    insert into private.operations_offline_day_adjustments(conflict_id,shop_id,original_business_day_id,original_order_id,owner_employee_id,total_minor,payment_movement_ids,original_reconciliation_id,original_reconciliation_snapshot,original_financial_snapshot)
    values(c.id,p_shop_id,d.id,c.order_id,p_actor_employee_id,canonical.total_minor,payments,rec_id,rec_snapshot,snapshot);
   end if;
  exception when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('ok',false,'code','invalid_count_allocation');
  when others then
   if sqlerrm='TUX_INVENTORY_INSUFFICIENT_STOCK' then return jsonb_build_object('ok',false,'code','stock_reconciliation_required');end if;
   if sqlerrm in ('invalid_count_allocation','count_allocation_conflict','canonical_state_changed','payment_mapping_required') then return jsonb_build_object('ok',false,'code',sqlerrm);end if;
   raise;
  end;
 end if;
 update private.operations_offline_conflicts set status='RESOLVED',owner_employee_id=p_actor_employee_id,decision=p_decision,resolution_note=review_note,command_id=p_command_id,command_fingerprint=fp,resolved_at=now(),canonical_resolution=canonical_projection where id=c.id;
 return jsonb_build_object('ok',true,'conflictId',c.id,'idempotentReplay',false);
end $$;
revoke all on function public.resolve_admin_offline_conflict_v1(uuid,uuid,uuid,uuid,text,text,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.resolve_admin_offline_conflict_v1(uuid,uuid,uuid,uuid,text,text,jsonb,bigint) to service_role;
