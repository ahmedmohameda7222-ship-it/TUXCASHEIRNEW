-- Preserve immutable placement identity and surface canonical order lifecycle
-- conflicts before any stock, payment or order mutation. Exact receipt retry is
-- still returned before the new check. No historical receipt is removed/edited.
create index if not exists operations_sync_receipts_order_placement_idx
 on public.operations_sync_event_receipts(shop_id, (envelope_json #>> '{payload,order,id}'))
 where event_type = 'ORDER_PLACED';

create or replace function private.assert_order_transition_precondition_v1(
  p_shop_id uuid,
  p_envelope jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $order_transition_precondition$
declare
  v_order_id uuid;
  v_from_status text;
  v_revision bigint;
  v_current_status text;
  v_current_revision bigint;
begin
  if p_shop_id is null
     or jsonb_typeof(p_envelope #> '{payload,order}') is distinct from 'object'
     or jsonb_typeof(p_envelope #> '{payload,transition}') is distinct from 'object' then
    raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';
  end if;

  begin
    v_order_id := (p_envelope #>> '{payload,order,id}')::uuid;
    v_from_status := p_envelope #>> '{payload,transition,fromStatus}';
    v_revision := (p_envelope #>> '{payload,transition,revision}')::bigint;
  exception
    when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';
  end;

  if v_order_id is null
     or v_from_status not in ('ACTIVE', 'DONE', 'CANCELLED', 'RETURNED')
     or v_revision is null
     or v_revision < 1 then
    raise exception 'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH';
  end if;

  select o.status, coalesce(o.operational_revision, 0)
    into v_current_status, v_current_revision
  from public.orders o
  where o.id = v_order_id
    and o.shop_id = p_shop_id
  for update;

  if not found then
    raise exception 'TUX_DEPENDENCY_MISSING:orders.%', v_order_id;
  end if;
  if v_revision > v_current_revision + 1 then
    raise exception 'TUX_DEPENDENCY_MISSING:order_revision.%:%', v_order_id, v_current_revision + 1;
  end if;
  if v_current_status is distinct from v_from_status
     or v_revision <> v_current_revision + 1 then
    raise exception 'TUX_ORDER_STALE_OPERATIONAL_REVISION:%:%', v_current_status, v_current_revision;
  end if;
end;
$order_transition_precondition$;

create or replace function public.ingest_tux_operations_materialization_v1(
  p_auth_user_id uuid,
  p_device_id uuid,
  p_envelope jsonb,
  p_payload_sha256 text,
  p_plan jsonb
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
