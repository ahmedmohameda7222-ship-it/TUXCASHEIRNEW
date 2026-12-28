begin;
-- Modern online delivery uses the same immutable requested/collected tender authority as pickup.
-- The legacy deferred-delivery flag remains intact. Its finance trigger must not process modern
-- tender rows, since they are inserted only on first settlement and use the online recognition
-- compensation trigger for subsequent status changes. No public checkout gate is changed here.
create or replace function private.guard_tux_online_payment_order_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare req public.online_order_requests%rowtype; i jsonb:=new.snapshot_json->'onlinePaymentIntent'; p jsonb; settlement jsonb:=new.snapshot_json->'onlinePaymentSettlement'; amount numeric; count_parts int; logic_count int; method_row public.payment_methods%rowtype;
begin
 if tg_op='INSERT' then
  if new.source='ONLINE' then select r.* into req from public.online_order_requests r join private.online_order_processing_reservations res on res.request_id=r.id and res.shop_id=r.shop_id where res.processing_order_id=new.id and r.shop_id=new.shop_id; end if;
  if req.requested_total_minor is null then if i is not null or settlement is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_INTENT_INVALID';end if;return new;end if;
  if new.idempotency_key<>req.id::text or new.source<>'ONLINE' or new.order_type_behavior_snapshot is distinct from (case req.fulfillment_preference when 'PICKUP' then 'TAKE_AWAY' when 'DELIVERY' then 'DELIVERY' else null end) or new.status<>'ACTIVE' or new.total_minor<>req.requested_total_minor or i is distinct from jsonb_build_object('requestedTotalMinor',req.requested_total_minor,'paymentPreference',req.payment_preference,'paymentAllocations',req.payment_allocations) or new.snapshot_json->'onlineCustomer' is distinct from jsonb_build_object('name',btrim(req.customer_name),'normalizedPhone',req.normalized_phone) or new.snapshot_json->'payments' is distinct from '[]'::jsonb or settlement is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_INTENT_INVALID';end if;
  if req.fulfillment_preference='DELIVERY' and (
    new.customer_name_snapshot is distinct from btrim(req.customer_name) or
    new.normalized_phone_snapshot is distinct from req.normalized_phone or
    new.address_snapshot is distinct from btrim(req.delivery_address) or
    new.delivery_zone_id is distinct from req.delivery_zone_id or
    new.delivery_zone_label_snapshot is distinct from req.delivery_zone_name or
    new.configured_delivery_fee_minor is distinct from req.delivery_fee_minor or
    new.final_delivery_fee_minor is distinct from req.delivery_fee_minor or
    new.snapshot_json#>>'{fulfillment,delivery,customerName}' is distinct from btrim(req.customer_name) or
    new.snapshot_json#>>'{fulfillment,delivery,normalizedPhone}' is distinct from req.normalized_phone or
    new.snapshot_json#>>'{fulfillment,delivery,address}' is distinct from btrim(req.delivery_address) or
    new.snapshot_json#>>'{fulfillment,delivery,zoneId}' is distinct from req.delivery_zone_id::text or
    new.snapshot_json#>>'{fulfillment,delivery,zoneLabel}' is distinct from req.delivery_zone_name or
    (new.snapshot_json#>>'{fulfillment,delivery,configuredFeeMinor}')::bigint is distinct from req.delivery_fee_minor or
    (new.snapshot_json#>>'{fulfillment,delivery,finalFeeMinor}')::bigint is distinct from req.delivery_fee_minor
  ) then raise exception 'TUX_SYNC_ONLINE_DELIVERY_QUOTE_MISMATCH'; end if;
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
  if new.order_type_behavior_snapshot='DELIVERY' and exists(
    select 1 from public.payment_method_zone_rules z
    where z.shop_id=new.shop_id and z.delivery_zone_id=new.delivery_zone_id and z.payment_method_id=method_row.id and not z.allowed
  ) then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
  if method_row.logic_type='CASH' then if (p->>'receivedMinor') is null or (p->>'changeMinor') is null or (p->>'receivedMinor')::numeric<(p->>'allocatedMinor')::numeric or (p->>'receivedMinor')::numeric-(p->>'allocatedMinor')::numeric<>(p->>'changeMinor')::numeric then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;elsif p->>'receivedMinor' is not null or p->>'changeMinor' is not null then raise exception 'TUX_SYNC_ONLINE_PAYMENT_SETTLEMENT_INVALID';end if;
 end loop;
 return new;
end $$;
revoke all on function private.guard_tux_online_payment_order_v1() from public,anon,authenticated,service_role;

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
  if new.allocated_minor <= 0 or exists(select 1 from public.orders o where o.id=new.order_id and o.shop_id=new.shop_id and o.delivery_settlement_deferred and not coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) then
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



create or replace function private.materialize_delivery_settlement_v2() returns trigger language plpgsql security definer
set search_path=pg_catalog,public,private,extensions as $$
declare v_payment public.payments%rowtype;v_business uuid;v_account uuid;v_amount bigint;v_last bigint;
 v_prior_count bigint;v_move uuid;v_source text;v_source_id text;v_type text;v_effect text;
begin
 if coalesce(new.snapshot_json ? 'onlinePaymentIntent',false) or not new.delivery_settlement_deferred or old.status=new.status or (old.status<>'DONE' and new.status<>'DONE') then return new;end if;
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


commit;
