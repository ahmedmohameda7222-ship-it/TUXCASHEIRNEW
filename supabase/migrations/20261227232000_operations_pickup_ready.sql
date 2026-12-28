-- A pickup-ready fact is operational only: it never changes the financial
-- ACTIVE lifecycle, reserves/consumes stock, or records payment recognition.
-- Existing in-flight requests remain compatible with older offline clients.
alter table public.online_order_requests add column ready_for_pickup_required boolean not null default false;
alter table public.online_order_requests alter column ready_for_pickup_required set default true;
alter table public.order_status_events drop constraint order_status_events_event_type_check;
alter table public.order_status_events add constraint order_status_events_event_type_check
check(event_type in ('PLACED','DISPATCHED','READY_FOR_PICKUP','MARKED_DONE','DONE_UNDONE','CANCELLED','DELIVERY_RETURNED'));

create function private.assert_tux_pickup_ready_transition_v1(p_shop uuid,p_envelope jsonb,p_plan jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare
 t text:=p_envelope->>'eventType';
 o public.orders%rowtype;
 next_order public.orders%rowtype;
 order_json jsonb:=p_envelope#>'{payload,order}';
 transition_json jsonb:=p_envelope#>'{payload,transition}';
 order_mutation jsonb;
 event_mutation jsonb;
 event_row public.order_status_events%rowtype;
 evt_at timestamptz;
 old_ready timestamptz;
 new_ready timestamptz;
 request_required boolean;
 linked_request boolean;
 order_id uuid:=(order_json->>'id')::uuid;
 revision bigint;
begin
 -- Only the new Ready event may introduce this milestone. Historical
 -- payloads without the optional field remain valid before any Ready event.
 if t='ORDER_PLACED' then
   if order_json#>>'{lifecycle,readyForPickupAt}' is not null or exists(
      select 1 from jsonb_array_elements(p_plan->'mutations') m
      where m->>'table'='orders' and m#>>'{row,snapshot_json,lifecycle,readyForPickupAt}' is not null) then
     raise exception 'TUX_PICKUP_READY_INVALID';
   end if;
   return;
 end if;
 select * into o from public.orders where id=order_id and shop_id=p_shop for update;
 if not found then raise exception 'TUX_DEPENDENCY_MISSING:orders.%',order_id; end if;
 old_ready:=(o.snapshot_json#>>'{lifecycle,readyForPickupAt}')::timestamptz;
 new_ready:=(order_json#>>'{lifecycle,readyForPickupAt}')::timestamptz;
 select ready_for_pickup_required,true into request_required,linked_request
 from public.online_order_requests where shop_id=p_shop and accepted_order_id=o.id and status='ACCEPTED' and fulfillment_preference='PICKUP';
 if t<>'ORDER_READY_FOR_PICKUP' then
   if old_ready is distinct from new_ready or exists(
      select 1 from jsonb_array_elements(p_plan->'mutations') m
      where m->>'table'='orders' and (m#>>'{row,snapshot_json,lifecycle,readyForPickupAt}')::timestamptz is distinct from old_ready) then
     raise exception 'TUX_PICKUP_READY_INVALID';
   end if;
   if t='ORDER_MARKED_DONE' and request_required and old_ready is null then
     raise exception 'TUX_PICKUP_READY_REQUIRED';
   end if;
   return;
 end if;
 evt_at:=(transition_json->>'at')::timestamptz;
 revision:=(transition_json->>'revision')::bigint;
 if o.status<>'ACTIVE' or o.source<>'ONLINE' or o.order_type_behavior_snapshot<>'TAKE_AWAY'
    or linked_request is distinct from true or old_ready is not null or evt_at is null or new_ready is distinct from evt_at
    or evt_at<o.created_at or p_envelope->>'aggregateType' is distinct from 'ORDER'
    or p_envelope->>'aggregateId' is distinct from o.id::text or p_envelope->>'businessDayId' is distinct from o.business_day_id::text
    or order_json->>'shopId' is distinct from p_shop::text or order_json->>'businessDayId' is distinct from o.business_day_id::text
    or transition_json->>'fromStatus' is distinct from 'ACTIVE' or transition_json->>'toStatus' is distinct from 'ACTIVE' or order_json->>'status' is distinct from 'ACTIVE'
    or transition_json->>'reason' is not null or transition_json->>'foodPrepared' is not null or transition_json->>'stockRestored' is not null
    or order_json#>>'{lifecycle,doneAt}' is not null or order_json#>>'{lifecycle,cancellation,at}' is not null or order_json#>>'{lifecycle,returned,at}' is not null
    or order_json#>>'{lifecycle,dispatchedAt}' is not null
    or (order_json#>>'{lifecycle,revision}')::bigint is distinct from revision
    or (order_json-'lifecycle') is distinct from (o.snapshot_json-'lifecycle')
    or jsonb_typeof(o.snapshot_json->'lifecycle') is distinct from 'object'
    or (coalesce(order_json->'lifecycle','{}') - array['revision','readyForPickupAt','dispatchedAt']) is distinct from (coalesce(o.snapshot_json->'lifecycle','{}') - array['revision','readyForPickupAt','dispatchedAt'])
    or jsonb_typeof(p_envelope#>'{payload,inventoryMovements}') is distinct from 'array' or jsonb_array_length(p_envelope#>'{payload,inventoryMovements}')<>0
    or p_envelope#>'{payload,deliveryFailedExpense}' is distinct from 'null'::jsonb
    or jsonb_array_length(p_plan->'mutations')<>2 then
   raise exception 'TUX_PICKUP_READY_INVALID';
 end if;
 select m into order_mutation from jsonb_array_elements(p_plan->'mutations') m where m->>'table'='orders';
 select m into event_mutation from jsonb_array_elements(p_plan->'mutations') m where m->>'table'='order_status_events';
 if order_mutation is null or event_mutation is null or order_mutation->>'mode' is distinct from 'UPDATE'
    or order_mutation->'conflictColumns' is distinct from '["id"]'::jsonb
    or order_mutation->'guard' is distinct from jsonb_build_object('kind','COMPARE_AND_SWAP_REVISION','column','operational_revision','incomingRevision',revision,'expectedRevision',revision-1,'statusColumn','status','expectedStatus','ACTIVE')
    or order_mutation#>'{row,snapshot_json}' is distinct from order_json
    or event_mutation->>'mode' is distinct from 'UPSERT' or event_mutation->'conflictColumns' is distinct from '["id"]'::jsonb then
   raise exception 'TUX_PICKUP_READY_INVALID';
 end if;
 next_order:=jsonb_populate_record(o,order_mutation->'row');
 event_row:=jsonb_populate_record(null::public.order_status_events,event_mutation->'row');
 if next_order.operational_revision is distinct from revision or next_order.updated_at is distinct from evt_at
    or (to_jsonb(next_order)-array['operational_revision','updated_at','snapshot_json']) is distinct from (to_jsonb(o)-array['operational_revision','updated_at','snapshot_json'])
    or event_row.id::text is distinct from p_envelope->>'eventId' or event_row.shop_id is distinct from p_shop
    or event_row.order_id is distinct from o.id or event_row.business_day_id is distinct from o.business_day_id
    or event_row.event_type is distinct from 'READY_FOR_PICKUP' or event_row.operational_revision is distinct from revision
    or event_row.from_status is distinct from 'ACTIVE' or event_row.to_status is distinct from 'ACTIVE'
    or event_row.worker_id::text is distinct from transition_json->>'workerId' or event_row.worker_name_snapshot is distinct from transition_json->>'workerName'
    or event_row.created_at is distinct from evt_at or event_row.idempotency_key is distinct from p_envelope->>'idempotencyKey'
    or event_row.reason is not null or event_row.restore_stock is not null or event_row.food_prepared is not null or event_row.note is not null
    or event_row.admin_employee_id is not null or event_row.reason_code_id is not null
    or exists(select 1 from public.order_status_events where id=event_row.id or (shop_id=p_shop and idempotency_key=event_row.idempotency_key))
    or not exists(select 1 from public.workers where id=event_row.worker_id and shop_id=p_shop) then
   raise exception 'TUX_PICKUP_READY_INVALID';
 end if;
end $$;
revoke all on function private.assert_tux_pickup_ready_transition_v1(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function private.ingest_tux_operations_materialization_with_day_fence_v1(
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
    'ORDER_READY_FOR_PICKUP',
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

  if v_event_type in ('ORDER_PLACED','ORDER_READY_FOR_PICKUP','ORDER_DISPATCHED','ORDER_MARKED_DONE','ORDER_DONE_UNDONE','ORDER_CANCELLED','DELIVERY_RETURNED') then
    perform private.assert_tux_pickup_ready_transition_v1(v_shop_id,p_envelope,p_plan);
  end if;

  -- A delayed financial fact must not silently change a closed day's
  -- reconciliation. Exact accepted event retries above remain replayable.
  -- Preserve existing identity/revision preconditions before this fence.
  -- Owner-reviewed late adjustments use their separate canonical workflow.
  if not p_authorized_owner_review and v_event_type in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_READY_FOR_PICKUP','ORDER_MARKED_DONE',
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


create or replace function public.record_tux_operations_offline_conflict_v1(p_auth_user_id uuid,p_device_id uuid,p_envelope jsonb,p_payload_sha256 text,p_plan jsonb,p_kind text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare s uuid:=(p_envelope->>'shopId')::uuid; ev uuid:=(p_envelope->>'eventId')::uuid; o uuid:=(p_envelope#>>'{payload,order,id}')::uuid; bd uuid:=(p_envelope->>'businessDayId')::uuid;
 c private.operations_offline_conflicts%rowtype; canonical public.orders%rowtype;
begin
 if not private.offline_conflict_device_v1(p_auth_user_id,p_device_id,s) then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 if s is null or ev is null or o is null or bd is null or p_envelope->>'aggregateType' is distinct from 'ORDER' or p_envelope->>'aggregateId' is distinct from o::text
 or p_plan->>'eventId' is distinct from ev::text or p_plan->>'shopId' is distinct from s::text or coalesce(p_payload_sha256,'') !~ '^[0-9a-f]{64}$'
 or (p_kind='STOCK_SHORTAGE' and p_envelope->>'eventType' is distinct from 'ORDER_PLACED')
 or (p_kind='LIFECYCLE_CONFLICT' and p_envelope->>'eventType' not in ('ORDER_MARKED_DONE','ORDER_DONE_UNDONE','ORDER_CANCELLED','ORDER_DISPATCHED','ORDER_READY_FOR_PICKUP','DELIVERY_RETURNED'))
 or p_kind not in ('STOCK_SHORTAGE','LIFECYCLE_CONFLICT') then raise exception 'TUX_SYNC_PROTOCOL_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('offline-conflict:'||ev::text,0));
 select * into c from private.operations_offline_conflicts where id=ev;
 if found then
  if c.shop_id<>s or c.device_id<>p_device_id or c.auth_user_id<>p_auth_user_id or c.original_hash<>p_payload_sha256 or c.original_envelope<>p_envelope or c.original_plan<>p_plan or c.kind<>p_kind then raise exception 'TUX_PROTOCOL_CONFLICT';end if;
  return jsonb_build_object('ok',true,'conflictId',ev);
 end if;
 select * into canonical from public.orders where id=o and shop_id=s;
 insert into private.operations_offline_conflicts(id,shop_id,device_id,auth_user_id,order_id,business_day_id,kind,original_envelope,original_plan,original_hash,canonical_status,canonical_revision,display_order_no,total_minor)
 values(ev,s,p_device_id,p_auth_user_id,o,bd,p_kind,p_envelope,p_plan,p_payload_sha256,canonical.status,canonical.operational_revision,(p_envelope#>>'{payload,order,displayOrderNo}')::bigint,(p_envelope#>>'{payload,order,totalMinor}')::bigint);
 return jsonb_build_object('ok',true,'conflictId',ev);
end $$;
revoke all on function public.record_tux_operations_offline_conflict_v1(uuid,uuid,jsonb,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.record_tux_operations_offline_conflict_v1(uuid,uuid,jsonb,text,jsonb,text) to service_role;

create or replace function public.report_tux_operations_offline_conflict_v1(p_auth_user_id uuid,p_device_id uuid,p_conflict_id uuid,p_events jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare c private.operations_offline_conflicts%rowtype; x jsonb; env jsonb; pl jsonb; h text; ev uuid; rev bigint;
 prior private.operations_offline_conflict_events%rowtype; n bigint; minrev bigint; maxrev bigint; final jsonb; acks jsonb;
begin
 select * into c from private.operations_offline_conflicts where id=p_conflict_id for update;
 if not found or c.device_id<>p_device_id or c.auth_user_id<>p_auth_user_id or not private.offline_conflict_device_v1(p_auth_user_id,p_device_id,c.shop_id) then raise exception 'TUX_DEVICE_NOT_AUTHORIZED';end if;
 if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) not between 1 and 50 then raise exception 'TUX_SYNC_PROTOCOL_INVALID';end if;
 for x in select value from jsonb_array_elements(p_events) loop
  env:=x->'envelope';pl:=x->'plan';h:=x->>'payloadSha256';ev:=(env->>'eventId')::uuid;
  rev:=case when env->>'eventType'='ORDER_PLACED' then 0 else (env#>>'{payload,transition,revision}')::bigint end;
  if ev is null or rev is null or rev<0 or coalesce(h,'') !~ '^[0-9a-f]{64}$'
  or env->>'shopId' is distinct from c.shop_id::text or env->>'businessDayId' is distinct from c.business_day_id::text
  or env->>'aggregateType' is distinct from 'ORDER' or env->>'aggregateId' is distinct from c.order_id::text or env#>>'{payload,order,id}' is distinct from c.order_id::text
  or pl->>'eventId' is distinct from ev::text or pl->>'shopId' is distinct from c.shop_id::text
  or env->>'eventType' not in ('ORDER_PLACED','ORDER_MARKED_DONE','ORDER_DONE_UNDONE','ORDER_CANCELLED','ORDER_DISPATCHED','ORDER_READY_FOR_PICKUP','DELIVERY_RETURNED')
  then raise exception 'TUX_SYNC_PROTOCOL_INVALID';end if;
  if ev=c.id and (h<>c.original_hash or env<>c.original_envelope or pl<>c.original_plan) then raise exception 'TUX_PROTOCOL_CONFLICT';end if;
  select * into prior from private.operations_offline_conflict_events where conflict_id=c.id and (event_id=ev or revision=rev);
  if found then
   if prior.event_id<>ev or prior.revision<>rev or prior.payload_hash<>h or prior.envelope<>env or prior.plan<>pl then raise exception 'TUX_PROTOCOL_CONFLICT';end if;
  elsif c.status='RESOLVED' then raise exception 'TUX_PROTOCOL_CONFLICT';
  else insert into private.operations_offline_conflict_events values(c.id,ev,rev,env,pl,h);end if;
 end loop;
 select count(*),min(revision),max(revision) into n,minrev,maxrev from private.operations_offline_conflict_events where conflict_id=c.id;
 select envelope into final from private.operations_offline_conflict_events where conflict_id=c.id and revision=maxrev;
 if c.status<>'RESOLVED' and n=maxrev-minrev+1 and (c.kind='LIFECYCLE_CONFLICT' or minrev=0) and exists(select 1 from private.operations_offline_conflict_events where conflict_id=c.id and event_id=c.id) then
  update private.operations_offline_conflicts set status='UNRESOLVED',local_status=final#>>'{payload,order,status}',local_revision=maxrev where id=c.id returning * into c;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('eventId',event_id,'payloadSha256',payload_hash,'accepted',exists(
  select 1 from public.operations_sync_event_receipts r where r.event_id=f.event_id and r.shop_id=c.shop_id and r.payload_sha256=f.payload_hash),
   'canonicalMovementIds',coalesce((select jsonb_agg(m.id order by m.id) from public.inventory_movements m
     join lateral jsonb_array_elements(coalesce(f.envelope#>'{payload,inventoryMovements}','[]'::jsonb)) original on original->>'id'=m.id::text
     where private.offline_conflict_movement_matches_v1(m,original,c.shop_id,c.order_id)),'[]'::jsonb),
   'movementConflict',exists(select 1 from public.inventory_movements m
     join lateral jsonb_array_elements(coalesce(f.envelope#>'{payload,inventoryMovements}','[]'::jsonb)) original on original->>'id'=m.id::text
     where not coalesce(private.offline_conflict_movement_matches_v1(m,original,c.shop_id,c.order_id),false))) order by revision),'[]'::jsonb) into acks
 from private.operations_offline_conflict_events f where conflict_id=c.id;
 return jsonb_build_object('ok',true,'conflictId',c.id,'status',c.status,'decision',c.decision,'resolvedAt',c.resolved_at,'events',acks,'canonicalResolution',c.canonical_resolution,'ownerEmployeeId',c.owner_employee_id);
end $$;
revoke all on function public.report_tux_operations_offline_conflict_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.report_tux_operations_offline_conflict_v1(uuid,uuid,uuid,jsonb) to service_role;

create or replace function public.read_admin_offline_conflicts_v1(p_actor_employee_id uuid,p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare b uuid:=private.offline_conflict_owner_v1(p_actor_employee_id,p_shop_id); result jsonb;
begin
 if b is null then return jsonb_build_object('ok',false,'code','permission_forbidden');end if;
 select coalesce(jsonb_agg(jsonb_build_object(
 'id',c.id,'kind',c.kind,'status',c.status,'orderId',c.order_id,'businessDayId',c.business_day_id,'businessDayDate',(d.started_at at time zone 'Africa/Cairo')::date,
 'displayOrderNo',c.display_order_no,'localStatus',c.local_status,'localRevision',c.local_revision,'canonicalStatus',o.status,'totalMinor',c.total_minor,'detectedAt',c.detected_at,'dayClosed',coalesce(d.status='CLOSED',false),'resolvedAt',c.resolved_at,
 'reason',case when c.kind='STOCK_SHORTAGE' then 'Offline inventory movement was rejected by canonical available stock.' else 'Local and canonical lifecycle actions conflict.' end,
 'availableDecisions',case
 when c.status='UNRESOLVED' and c.kind='STOCK_SHORTAGE' and c.local_status='DONE' and o.id is null
 and not exists(select 1 from private.operations_offline_conflict_events e where e.conflict_id=c.id and e.envelope->>'eventType' not in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_READY_FOR_PICKUP','ORDER_MARKED_DONE'))
 then jsonb_build_array('CONFIRM_LOCAL_SALE','CONFIRM_LOCAL_SALE_FROM_COUNT')
 when c.status='UNRESOLVED' and c.kind='LIFECYCLE_CONFLICT'
 and not exists(select 1 from private.operations_offline_conflict_events evidence_row where evidence_row.conflict_id=c.id and evidence_row.envelope#>'{payload,deliveryFailedExpense}' is not null and evidence_row.envelope#>'{payload,deliveryFailedExpense}'<>'null'::jsonb)
 and o.id is not null and o.operational_revision is not distinct from c.canonical_revision and o.status is not distinct from c.canonical_status then jsonb_build_array('CONFIRM_CANONICAL')
 else '[]'::jsonb end,
 'inventoryRequirements',coalesce((select jsonb_agg(jsonb_build_object('inventoryItemId',q.item_id,'itemName',i.name,'unitLabel',i.unit_label,'requiredMicros',q.required_micros,
 'candidates',coalesce((select jsonb_agg(jsonb_build_object('movementId',k.movement_id,'createdAt',k.created_at,'remainingMicros',k.remaining_micros,'note',k.note) order by k.created_at desc,k.movement_id)
 from private.offline_conflict_count_candidates_v1(c.id) k where k.item_id=q.item_id),'[]'::jsonb))) from private.offline_conflict_requirements_v1(c.id) q join public.inventory_items i on i.id=q.item_id and i.shop_id=c.shop_id),'[]'::jsonb)
 ) order by c.detected_at,c.id),'[]'::jsonb) into result
 from private.operations_offline_conflicts c left join public.business_days d on d.id=c.business_day_id and d.shop_id=c.shop_id
 left join public.orders o on o.id=c.order_id and o.shop_id=c.shop_id where c.shop_id=p_shop_id and c.status='UNRESOLVED';
 return jsonb_build_object('ok',true,'conflicts',result);
end $$;
revoke all on function public.read_admin_offline_conflicts_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_admin_offline_conflicts_v1(uuid,uuid) to service_role;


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
  canonical_projection:=jsonb_build_object('status',canonical.status,'revision',canonical.operational_revision,'dispatchedAt',canonical.dispatched_at,'readyForPickupAt',canonical.snapshot_json#>>'{lifecycle,readyForPickupAt}','doneAt',canonical.done_at,
  'cancellation',case when canonical.status='CANCELLED' then jsonb_build_object('at',canonical.cancelled_at,'workerId',canonical.cancelled_by_worker_id,'workerName',coalesce(canonical.cancelled_by_worker_name_snapshot,'Admin'),
  'adminEmployeeId',canonical.cancelled_by_admin_employee_id,'foodPrepared',canonical.cancellation_food_prepared,'stockRestored',canonical.cancellation_stock_restored,'reason',canonical.cancellation_reason,'note',canonical_event.note) else null end,
  'returned',case when canonical.status='RETURNED' then jsonb_build_object('at',canonical.returned_at,'workerId',canonical.returned_by_worker_id,'workerName',canonical.returned_by_worker_name_snapshot,'reason',canonical.return_reason,'note',canonical_event.note) else null end);

 else
  if c.kind<>'STOCK_SHORTAGE' or c.local_status<>'DONE' or canonical.id is not null
  or exists(select 1 from private.operations_offline_conflict_events e where e.conflict_id=c.id and e.envelope->>'eventType' not in ('ORDER_PLACED','ORDER_DISPATCHED','ORDER_READY_FOR_PICKUP','ORDER_MARKED_DONE'))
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
