-- PostgreSQL jsonb encodes timestamptz as +00:00 with varying fractions,
-- but the immutable domain/Edge parser requires millisecond ISO UTC Z.
-- Normalize only relational projections; do not rewrite stored snapshots,
-- receipts, timestamps, worker sessions, or financial records.
-- A read-only recovery contract for existing canonical OPEN business days.
-- STABLE uses the calling statement's single MVCC snapshot: no mixed-time rows,
-- locks, new business days, stock mutations, receipts, or credential disclosure.
create or replace function public.read_tux_operations_business_day_snapshot_v3(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_local_day_id uuid
) returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, public, private
set timezone = 'UTC' as $$
declare
  v_shop uuid;
  v_day public.business_days%rowtype;
  v_order public.orders%rowtype;
  v_expense public.expenses%rowtype;
  v_local_status text;
  v_open_count bigint := 0;
  v_day_json jsonb;
  v_orders jsonb := '[]'::jsonb;
  v_expenses jsonb := '[]'::jsonb;
  v_sessions jsonb := '[]'::jsonb;
  v_workers jsonb := '[]'::jsonb;
  v_reconciliation jsonb;
  v_snapshot jsonb;
  v_json jsonb;
  v_expected jsonb;
  v_actual jsonb;
begin
  select d.shop_id into v_shop from public.devices d
  join public.shop_memberships m on m.shop_id=d.shop_id and m.auth_user_id=d.auth_user_id
  where d.id=p_device_id and d.auth_user_id=p_auth_user_id
    and d.active and m.active and m.role='OPERATIONS_DEVICE';
  if v_shop is null then raise exception 'TUX_DEVICE_NOT_AUTHORIZED'; end if;

  select status into v_local_status from public.business_days
  where id=p_local_day_id and shop_id=v_shop;
  select * into v_day from public.business_days where shop_id=v_shop and status='OPEN';

  if v_day.id is null then
    return jsonb_build_object('shopId',v_shop,'openDayId',null,'openDay',null,
      'openWorkerCount',0,'localDayStatus',v_local_status,'snapshot',null);
  end if;
  v_day_json := jsonb_build_object(
    'id',v_day.id,'shopId',v_shop,'status','OPEN','startedAt',to_char(v_day.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'startedByWorkerId',v_day.started_by_worker_id,'endedAt',null,'endedByWorkerId',null,
    'lastAllocatedDisplayOrderNo',v_day.last_allocated_display_order_no);

  if p_local_day_id is distinct from v_day.id and exists(
    select 1 from public.orders where shop_id=v_shop and business_day_id=v_day.id and status='ACTIVE'
  ) then
    raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:active_orders_need_original_device';
  end if;

  -- Administrative refunds do not exist in the local OrderSnapshot contract.
  -- Never reconstruct expected cash from gross payments if one was posted.
  if exists(select 1 from public.admin_order_refunds r
    join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
    where r.shop_id=v_shop and o.business_day_id=v_day.id and r.state='POSTED')
    or exists(select 1 from public.cashier_reconciliations r
      where r.shop_id=v_shop and r.business_day_id=v_day.id) then
    raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:unsupported_financial_history';
  end if;

  for v_order in select * from public.orders
    where shop_id=v_shop and business_day_id=v_day.id order by display_order_no,id
  loop
    v_json := v_order.snapshot_json;
    -- The materializer persists exact domain snapshots. Legacy rows or Admin
    -- lifecycle changes may not update them: fail closed instead of guessing.
    if jsonb_typeof(v_json) is distinct from 'object'
      or jsonb_typeof(v_json->'items') is distinct from 'array'
      or jsonb_typeof(v_json->'payments') is distinct from 'array'
      or not (v_json @> jsonb_build_object(
        'id',v_order.id,'shopId',v_shop,'businessDayId',v_day.id,
        'displayOrderNo',v_order.display_order_no,'idempotencyKey',v_order.idempotency_key,
        'status',v_order.status,'source',v_order.source,
        'operatorWorkerId',v_order.operator_worker_id,'operatorName',v_order.operator_name_snapshot,
        'itemsSubtotalMinor',v_order.items_subtotal_minor,'discountMinor',v_order.discount_minor,
        'deliveryFeeMinor',v_order.final_delivery_fee_minor,'totalMinor',v_order.total_minor,
        'orderNote',v_order.order_note))
      or coalesce((v_json #>> '{lifecycle,revision}')::bigint,0)<>v_order.operational_revision
      or (v_json #>> '{lifecycle,doneAt}')::timestamptz is distinct from v_order.done_at
      or (v_json #>> '{lifecycle,dispatchedAt}')::timestamptz is distinct from v_order.dispatched_at
      or (v_json #>> '{lifecycle,cancellation,at}')::timestamptz is distinct from v_order.cancelled_at
      or (v_json #>> '{lifecycle,returned,at}')::timestamptz is distinct from v_order.returned_at
      or coalesce((v_json->>'serviceChargeMinor')::bigint,0)<>v_order.service_charge_minor
      or coalesce((v_json->>'taxMinor')::bigint,0)<>v_order.tax_minor
      or (v_json->>'createdAt')::timestamptz is distinct from v_order.created_at
      or v_json #>> '{fulfillment,orderTypeId}' is distinct from v_order.order_type_id::text
      or v_json #>> '{fulfillment,behavior}' is distinct from v_order.order_type_behavior_snapshot
      or v_json #>> '{fulfillment,orderTypeLabel}' is distinct from v_order.order_type_label_snapshot
      or v_order.display_order_no>v_day.last_allocated_display_order_no then
      raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:order_snapshot';
    end if;

    -- Compare exact, ordered immutable rows. Item snapshots include names,
    -- modifiers and combo beverages; payment allocations and tender facts
    -- must match the canonical ledger, including part ordering.
    select coalesce(jsonb_agg(i.snapshot_json order by i.line_position,i.id),'[]'::jsonb)
      into v_actual from public.order_items i where i.shop_id=v_shop and i.order_id=v_order.id;
    if v_actual is distinct from v_json->'items' or exists(
      select 1 from public.order_items i
      where i.shop_id=v_shop and i.order_id=v_order.id and
        (not (i.snapshot_json @> jsonb_build_object('id',i.id,'productId',i.product_id,
          'productName',i.product_name_snapshot,'unitPriceMinor',i.unit_price_minor,
          'quantity',i.quantity,'itemNote',i.item_note))
        or jsonb_typeof(i.snapshot_json->'modifiers') is distinct from 'array'
        or jsonb_typeof(i.snapshot_json->'comboBeverages') is distinct from 'array'
        or coalesce((select jsonb_agg(jsonb_build_object(
            'modifierId',m.modifier_id,'label',m.modifier_label_snapshot,
            'unitPriceMinor',m.unit_price_minor,'quantity',m.quantity) order by m.position)
            from public.order_item_modifiers m where m.shop_id=v_shop and m.order_item_id=i.id),'[]'::jsonb)
          is distinct from i.snapshot_json->'modifiers'
        or coalesce((select jsonb_agg(jsonb_build_object(
            'productId',b.beverage_product_id,'label',b.beverage_label_snapshot) order by b.unit_index)
            from public.order_item_combo_beverages b where b.shop_id=v_shop and b.order_item_id=i.id),'[]'::jsonb)
          is distinct from i.snapshot_json->'comboBeverages')
    ) then
      raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:order_items';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',p.id,'methodId',p.payment_method_id,'label',p.payment_method_label_snapshot,
      'logicType',p.logic_type_snapshot,'allocatedMinor',p.allocated_minor,
      'receivedMinor',p.received_minor,'changeMinor',p.change_minor)
      order by p.part_index),'[]'::jsonb)
    into v_actual from public.payments p where p.shop_id=v_shop and p.order_id=v_order.id;
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',p->'id','methodId',p #> '{method,id}','label',p #> '{method,label}',
      'logicType',p #> '{method,logicType}','allocatedMinor',p->'allocatedMinor',
      'receivedMinor',p->'receivedMinor','changeMinor',p->'changeMinor')
      order by position),'[]'::jsonb)
    into v_expected from jsonb_array_elements(v_json->'payments') with ordinality as x(p,position);
    if v_actual is distinct from v_expected then
      raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:payments';
    end if;
  end loop;
  select coalesce(jsonb_agg(snapshot_json order by display_order_no,id),'[]'::jsonb)
    into v_orders from public.orders where shop_id=v_shop and business_day_id=v_day.id;

  for v_expense in select * from public.expenses
    where shop_id=v_shop and business_day_id=v_day.id order by created_at,id
  loop
    v_json := v_expense.snapshot_json;
    if jsonb_typeof(v_json) is distinct from 'object'
      or not (v_json @> jsonb_build_object('id',v_expense.id,'shopId',v_shop,
        'businessDayId',v_day.id,'kind',v_expense.kind,'description',v_expense.description,
        'amountMinor',v_expense.amount_minor,'paidFrom',v_expense.paid_from,'note',v_expense.note,
        'orderId',v_expense.order_id,'createdByWorkerId',v_expense.created_by_worker_id))
      or (v_json->>'createdAt')::timestamptz is distinct from v_expense.created_at
      or (v_expense.kind='MANUAL' and (
        jsonb_typeof(v_json->'lifecycle') is distinct from 'object'
        or (v_json #>> '{lifecycle,revision}')::bigint is distinct from v_expense.lifecycle_revision::bigint
        or (v_json #>> '{lifecycle,updatedAt}')::timestamptz is distinct from v_expense.lifecycle_updated_at
        or (v_json #>> '{lifecycle,updatedByWorkerId}')::uuid is distinct from v_expense.lifecycle_updated_by_worker_id
        or (v_json #>> '{lifecycle,deletedAt}')::timestamptz is distinct from v_expense.deleted_at
        or (v_json #>> '{lifecycle,deletedByWorkerId}')::uuid is distinct from v_expense.deleted_by_worker_id
      )) then
      raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:expense_snapshot';
    end if;
  end loop;
  select coalesce(jsonb_agg(snapshot_json order by created_at,id),'[]'::jsonb)
    into v_expenses from public.expenses where shop_id=v_shop and business_day_id=v_day.id;

  select count(*) filter(where ended_at is null),
    coalesce(jsonb_agg(jsonb_build_object('id',id,'shopId',shop_id,
      'businessDayId',business_day_id,'workerId',worker_id,'deviceId',device_id,
      'startedAt',to_char(started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'endedAt',to_char(ended_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by started_at,id),'[]'::jsonb)
  into v_open_count,v_sessions
  from public.worker_sessions where shop_id=v_shop and business_day_id=v_day.id;

  select jsonb_build_object('id',r.id,'shopId',r.shop_id,'businessDayId',r.business_day_id,
    'createdByWorkerId',r.created_by_worker_id,'createdAt',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'lines',
    (select coalesce(jsonb_agg(jsonb_build_object(
      'paymentMethod',jsonb_build_object('id',l.payment_method_id,
        'label',l.payment_method_label_snapshot,'logicType',l.logic_type_snapshot),
      'expectedMinor',l.expected_minor,'actualMinor',l.actual_minor,'differenceMinor',l.difference_minor,
      'varianceReason',l.variance_reason) ||
      case when l.variance_reason_code_snapshot is not null then
        jsonb_build_object('varianceReasonCode',l.variance_reason_code_snapshot) else '{}'::jsonb end
      order by l.payment_method_id),'[]'::jsonb)
     from public.reconciliation_lines l where l.shop_id=v_shop and l.reconciliation_id=r.id))
  into v_reconciliation from public.reconciliations r
  where r.shop_id=v_shop and r.business_day_id=v_day.id;
  if v_reconciliation is not null and jsonb_array_length(v_reconciliation->'lines')=0 then
    raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:reconciliation_lines';
  end if;

  -- Strict allowlist of identities needed by historical records and relational
  -- foreign keys. A fresh device does not receive PIN hashes or other secrets.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',w.id,'shopId',w.shop_id,'displayName',w.display_name,'active',w.active)
    order by w.id),'[]'::jsonb)
  into v_workers from public.workers w
  where w.shop_id=v_shop and w.id in (
    select v_day.started_by_worker_id
    union select worker_id from public.worker_sessions where shop_id=v_shop and business_day_id=v_day.id
    union select operator_worker_id from public.orders where shop_id=v_shop and business_day_id=v_day.id
    union select cancelled_by_worker_id from public.orders where shop_id=v_shop and business_day_id=v_day.id
    union select returned_by_worker_id from public.orders where shop_id=v_shop and business_day_id=v_day.id
    union select created_by_worker_id from public.expenses where shop_id=v_shop and business_day_id=v_day.id
    union select lifecycle_updated_by_worker_id from public.expenses where shop_id=v_shop and business_day_id=v_day.id
    union select deleted_by_worker_id from public.expenses where shop_id=v_shop and business_day_id=v_day.id
    union select created_by_worker_id from public.reconciliations where shop_id=v_shop and business_day_id=v_day.id
  );
  v_snapshot := jsonb_build_object('version',1,'dayId',v_day.id,'orders',v_orders,
    'expenses',v_expenses,'sessions',v_sessions,'workers',v_workers,'reconciliation',v_reconciliation);
  -- xmax is the nondecreasing observation horizon, NOT a unique mutation counter.
  -- The content fingerprint distinguishes two visible states at the same horizon.
  v_snapshot := v_snapshot || jsonb_build_object(
    'revision',pg_snapshot_xmax(pg_current_snapshot())::text,
    'fingerprint',encode(extensions.digest(convert_to(
      jsonb_build_array(v_day_json,v_snapshot)::text,'UTF8'),'sha256'),'hex'));
  return jsonb_build_object('shopId',v_shop,'openDayId',v_day.id,'openDay',v_day_json,
    'openWorkerCount',v_open_count,'localDayStatus',v_local_status,'snapshot',v_snapshot);
exception
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'TUX_CANONICAL_SNAPSHOT_INCOMPLETE:invalid_persisted_value';
end;
$$;
revoke all on function public.read_tux_operations_business_day_snapshot_v3(uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.read_tux_operations_business_day_snapshot_v3(uuid,uuid,uuid)
  to service_role;
