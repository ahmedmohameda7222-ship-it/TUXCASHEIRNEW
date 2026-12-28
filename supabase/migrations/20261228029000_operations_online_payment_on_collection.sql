begin;
-- Modern online pickup placement persists the server-validated request, not any tender.
create function private.guard_tux_online_payment_order_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare req public.online_order_requests%rowtype; i jsonb:=new.snapshot_json->'onlinePaymentIntent'; p jsonb; settlement jsonb:=new.snapshot_json->'onlinePaymentSettlement'; amount numeric; count_parts int; logic_count int; method_row public.payment_methods%rowtype;
begin
 if tg_op='INSERT' then
  if new.source='ONLINE' then select r.* into req from public.online_order_requests r join private.online_order_processing_reservations res on res.request_id=r.id and res.shop_id=r.shop_id where res.processing_order_id=new.id and r.shop_id=new.shop_id; end if;
  if req.requested_total_minor is null then if i is not null or settlement is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_INTENT_INVALID';end if;return new;end if;
  if new.idempotency_key<>req.id::text or new.source<>'ONLINE' or new.order_type_behavior_snapshot<>'TAKE_AWAY' or new.status<>'ACTIVE' or new.total_minor<>req.requested_total_minor or i is distinct from jsonb_build_object('requestedTotalMinor',req.requested_total_minor,'paymentPreference',req.payment_preference,'paymentAllocations',req.payment_allocations) or new.snapshot_json->'onlineCustomer' is distinct from jsonb_build_object('name',btrim(req.customer_name),'normalizedPhone',req.normalized_phone) or new.snapshot_json->'payments' is distinct from '[]'::jsonb or settlement is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_INTENT_INVALID';end if;
  return new;
 end if;
 if i is distinct from old.snapshot_json->'onlinePaymentIntent' or new.snapshot_json->'onlineCustomer' is distinct from old.snapshot_json->'onlineCustomer' then raise exception 'TUX_SYNC_ONLINE_PAYMENT_INTENT_IMMUTABLE';end if;
 if i is null then if settlement is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_INTENT_INVALID';end if;return new;end if;
 if old.snapshot_json ? 'onlinePaymentSettlement' then
  if settlement is distinct from old.snapshot_json->'onlinePaymentSettlement' or new.snapshot_json->'payments' is distinct from old.snapshot_json->'payments' then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_IMMUTABLE';end if;return new;
 end if;
 if settlement is null then if new.status='DONE' or new.snapshot_json->'payments' is distinct from '[]'::jsonb then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_REQUIRED';end if;return new;end if;
 if old.status<>'ACTIVE' or new.status<>'DONE' or jsonb_typeof(settlement) is distinct from 'object' or (settlement->>'settledAt')::timestamptz is distinct from new.done_at or not exists(select 1 from public.workers w where w.shop_id=new.shop_id and w.id=(settlement->>'workerId')::uuid) or jsonb_typeof(new.snapshot_json->'payments') is distinct from 'array' then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
 select count(*),coalesce(sum((v->>'allocatedMinor')::numeric),0),count(distinct v#>>'{method,logicType}') into count_parts,amount,logic_count from jsonb_array_elements(new.snapshot_json->'payments') x(v);
 if count_parts not between 1 and 2 or count_parts<>logic_count or amount<>new.total_minor then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
 for p in select value from jsonb_array_elements(new.snapshot_json->'payments') loop
  select * into method_row from public.payment_methods m where m.shop_id=new.shop_id and m.id=(p#>>'{method,id}')::uuid;
  if not found or not method_row.active or method_row.channel not in ('ONLINE','BOTH') or method_row.logic_type is distinct from p#>>'{method,logicType}' or not(method_row.logic_type='CASH' or (method_row.logic_type='DIGITAL' and coalesce(upper(btrim(method_row.integration_reference)),upper(regexp_replace(method_row.display_name,'\s+','','g')))='INSTAPAY')) or (p->>'allocatedMinor')::numeric<=0 or (method_row.requires_reference and btrim(coalesce(p->>'reference',''))='') or (method_row.manual_confirmation_required and coalesce((p->>'manuallyConfirmed')::boolean,false)=false) then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
  if method_row.logic_type='CASH' then if (p->>'receivedMinor') is null or (p->>'changeMinor') is null or (p->>'receivedMinor')::numeric<(p->>'allocatedMinor')::numeric or (p->>'receivedMinor')::numeric-(p->>'allocatedMinor')::numeric<>(p->>'changeMinor')::numeric then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;elsif p->>'receivedMinor' is not null or p->>'changeMinor' is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
 end loop;
 return new;
end $$;
revoke all on function private.guard_tux_online_payment_order_v1() from public,anon,authenticated,service_role;
create trigger tux_guard_online_payment_order before insert or update of snapshot_json on public.orders for each row execute function private.guard_tux_online_payment_order_v1();
-- Relational tender rows may only be posted at the first collection, and must
-- correspond exactly to the immutable final snapshot and event time.
create function private.guard_tux_online_payment_part_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; p jsonb;
begin
 select * into o from public.orders where shop_id=new.shop_id and id=new.order_id;
 if not coalesce(o.snapshot_json ? 'onlinePaymentIntent',false) then return new;end if;
 if not(o.snapshot_json ? 'onlinePaymentSettlement') or o.status<>'DONE' then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_REQUIRED';end if;
 select value into p from jsonb_array_elements(o.snapshot_json->'payments') x(value) where value->>'id'=new.id::text;
 if p is null or p#>>'{method,id}' is distinct from new.payment_method_id::text or p#>>'{method,logicType}' is distinct from new.logic_type_snapshot or p#>>'{method,label}' is distinct from new.payment_method_label_snapshot or (p->>'allocatedMinor')::bigint is distinct from new.allocated_minor or (p->>'receivedMinor')::bigint is distinct from new.received_minor or (p->>'changeMinor')::bigint is distinct from new.change_minor or new.created_at is distinct from (o.snapshot_json#>>'{onlinePaymentSettlement,settledAt}')::timestamptz then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
 return new;
end $$;
revoke all on function private.guard_tux_online_payment_part_v1() from public,anon,authenticated,service_role;
create trigger tux_guard_online_payment_part before insert on public.payments for each row execute function private.guard_tux_online_payment_part_v1();
create function private.assert_tux_online_collection_allocation_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; n bigint; amount numeric;
begin
 select * into o from public.orders where shop_id=new.shop_id and id=(new.envelope_json#>>'{payload,order,id}')::uuid;
 if not coalesce(o.snapshot_json ? 'onlinePaymentIntent',false) then return new;end if;
 select count(*),coalesce(sum(p.allocated_minor::numeric),0) into n,amount from public.payments p where p.shop_id=o.shop_id and p.order_id=o.id;
 if n<>jsonb_array_length(o.snapshot_json->'payments') or amount<>o.total_minor then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
 return new;
end $$;
revoke all on function private.assert_tux_online_collection_allocation_v1() from public,anon,authenticated,service_role;
create trigger tux_online_collection_allocation before insert on public.operations_sync_event_receipts for each row when(new.event_type='ORDER_MARKED_DONE') execute function private.assert_tux_online_collection_allocation_v1();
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
  v_current_snapshot jsonb;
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

  select o.status, coalesce(o.operational_revision, 0), o.snapshot_json
    into v_current_status, v_current_revision, v_current_snapshot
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
  -- Lifecycle events may advance status and lifecycle only. A stale local
  -- snapshot must not rewrite the immutable placed order, because that
  -- would diverge from relational line/payment facts and block End Day.
  -- Existing legacy rows without a canonical snapshot retain their previous
  -- recovery path. Use the existing owner-review stale-event contract; the
  -- suffix distinguishes same-revision immutable snapshot conflicts in logs.
  if jsonb_typeof(v_current_snapshot)='object' and not coalesce((
    p_envelope->>'eventType'='ORDER_MARKED_DONE' and v_current_status='ACTIVE'
    and jsonb_typeof(v_current_snapshot->'onlinePaymentIntent')='object'
    and not (v_current_snapshot ? 'onlinePaymentSettlement') and v_current_snapshot->'payments'='[]'::jsonb
    and jsonb_typeof(p_envelope#>'{payload,order,onlinePaymentSettlement}')='object'
    and p_envelope#>>'{payload,order,onlinePaymentSettlement,workerId}'=p_envelope#>>'{payload,transition,workerId}'
    and (p_envelope#>>'{payload,order,onlinePaymentSettlement,settledAt}')::timestamptz=(p_envelope#>>'{payload,transition,at}')::timestamptz
    and (v_current_snapshot-array['status','lifecycle','payments','onlinePaymentSettlement']) is not distinct from ((p_envelope#>'{payload,order}')-array['status','lifecycle','payments','onlinePaymentSettlement'])
  ),false) and (v_current_snapshot-array['status','lifecycle']) is distinct from ((p_envelope#>'{payload,order}')-array['status','lifecycle']) then
    raise exception 'TUX_ORDER_STALE_OPERATIONAL_REVISION:%:%:immutable_snapshot_mismatch',
      v_current_status, v_current_revision;
  end if;
end;
$order_transition_precondition$;
revoke all on function private.assert_order_transition_precondition_v1(uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.assert_tux_placement_payment_allocation_v1()
returns trigger language plpgsql security definer set search_path=''
as $$
declare
  v_order_id uuid;
  v_total bigint;
  v_sum numeric;
  v_count bigint;
  v_payment_snapshot jsonb;
  v_item_snapshot jsonb;
begin
  v_order_id:=(new.envelope_json#>>'{payload,order,id}')::uuid;
  select case when snapshot_json ? 'onlinePaymentIntent' and not(snapshot_json ? 'onlinePaymentSettlement') then 0 else total_minor end into v_total from public.orders where shop_id=new.shop_id and id=v_order_id;
  if not found then raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH'; end if;
  select count(*),coalesce(sum(p.allocated_minor::numeric),0) into v_count,v_sum
    from public.payments p where p.shop_id=new.shop_id and p.order_id=v_order_id;
  if v_sum is distinct from v_total::numeric then raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH';end if;
  v_payment_snapshot:=new.envelope_json#>'{payload,order,payments}';
  if jsonb_typeof(v_payment_snapshot)='array' and (
      jsonb_array_length(v_payment_snapshot)<>v_count or
      (select count(distinct value->>'id') from jsonb_array_elements(v_payment_snapshot))<>v_count or
      exists(select 1 from jsonb_array_elements(v_payment_snapshot) x(value)
       where not exists(select 1 from public.payments p where p.shop_id=new.shop_id and p.order_id=v_order_id and p.id::text=x.value->>'id'))
    ) then raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH';end if;
  v_item_snapshot:=new.envelope_json#>'{payload,order,items}';
  -- Older internal fixture/import envelopes may not carry item IDs; live
  -- V1 client snapshots always do. Validate identity when supplied.
  if jsonb_typeof(v_item_snapshot)='array' and not exists(
       select 1 from jsonb_array_elements(v_item_snapshot) x(value) where x.value->>'id' is null)
      and ((select count(*) from public.order_items i where i.shop_id=new.shop_id and i.order_id=v_order_id)<>jsonb_array_length(v_item_snapshot)
       or (select count(distinct value->>'id') from jsonb_array_elements(v_item_snapshot))<>jsonb_array_length(v_item_snapshot)
       or exists(select 1 from jsonb_array_elements(v_item_snapshot) x(value)
           where not exists(select 1 from public.order_items i where i.shop_id=new.shop_id and i.order_id=v_order_id and i.id::text=x.value->>'id'))) then
    raise exception 'TUX_SYNC_ORDER_ITEM_IDENTITY_MISMATCH';
  end if;
  if exists(select 1 from public.payments p join public.finance_movements f
      on f.source_id=p.id::text and f.source_kind='PAYMENT' and f.source_effect='SALE'
      where p.shop_id=new.shop_id and p.order_id=v_order_id and f.amount_minor is distinct from p.allocated_minor) then
    raise exception 'TUX_SYNC_ORDER_PAYMENT_ALLOCATION_MISMATCH';
  end if;
  return new;
end;
$$;
revoke all on function private.assert_tux_placement_payment_allocation_v1() from public,anon,authenticated,service_role;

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
  select bs.business_id,coalesce((o.snapshot_json#>>'{onlinePaymentSettlement,workerId}')::uuid,o.operator_worker_id) into v_business_id,v_worker_id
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


commit;
