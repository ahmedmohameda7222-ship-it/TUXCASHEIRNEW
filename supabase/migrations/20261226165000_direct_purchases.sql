-- Actual purchases, not a second order workflow. All records and commands are
-- internal; only scoped, authenticated service-role RPCs expose them.
create table private.direct_purchases (
 id uuid primary key default gen_random_uuid(),
 business_id uuid not null references public.businesses(id),
 shop_id uuid not null references public.shops(id),
 supplier_id uuid references public.suppliers(id),
 supplier_name text,
 actor_employee_id uuid references public.business_employees(id),
 actor_worker_id uuid references public.workers(id),
 actor_name text not null,
 note text,
 total_minor bigint not null check(total_minor between 0 and 9007199254740991),
 created_at timestamptz not null default now(),
 cancelled_at timestamptz,
 cancelled_by uuid references public.business_employees(id),
 cancelled_by_name text,
 cancel_reason text,
 check ((actor_employee_id is null)<>(actor_worker_id is null)),
 check ((cancelled_at is null and cancelled_by is null and cancel_reason is null)
     or (cancelled_at is not null and cancelled_by is not null and cancel_reason is not null))
);
create index direct_purchases_shop_created_idx on private.direct_purchases(shop_id,created_at desc,id);
create table private.direct_purchase_lines (
 id uuid primary key default gen_random_uuid(),
 purchase_id uuid not null references private.direct_purchases(id),
 inventory_item_id uuid not null references public.inventory_items(id),
 item_name text not null,
 unit_label text not null,
 purchase_unit_label text not null,
 factor_micros bigint not null check(factor_micros>0),
 quantity_micros bigint not null check(quantity_micros>0),
 base_micros bigint not null check(base_micros>0),
 unit_cost_minor bigint not null check(unit_cost_minor>=0),
 base_unit_cost_minor numeric(20,6) not null check(base_unit_cost_minor>=0),
 total_minor bigint not null check(total_minor>=0),
 movement_id uuid not null unique references public.inventory_movements(id),
 unique(purchase_id,inventory_item_id)
);
create index direct_purchase_lines_item_idx on private.direct_purchase_lines(inventory_item_id,purchase_id);
create table private.direct_purchase_returns (
 id uuid primary key default gen_random_uuid(),
 purchase_id uuid not null references private.direct_purchases(id),
 actor_employee_id uuid not null references public.business_employees(id),
 actor_name text not null,
 reason text not null,
 total_minor bigint not null check(total_minor>=0),
 refund_minor bigint not null check(refund_minor>=0 and refund_minor<=total_minor),
 created_at timestamptz not null default now()
);
create index direct_purchase_returns_purchase_idx on private.direct_purchase_returns(purchase_id,created_at,id);
create table private.direct_purchase_return_lines (
 id uuid primary key default gen_random_uuid(),
 return_id uuid not null references private.direct_purchase_returns(id),
 purchase_line_id uuid not null references private.direct_purchase_lines(id),
 quantity_micros bigint not null check(quantity_micros>0),
 base_micros bigint not null check(base_micros>0),
 total_minor bigint not null check(total_minor>=0),
 movement_id uuid not null unique references public.inventory_movements(id),
 unique(return_id,purchase_line_id)
);
create index direct_purchase_return_lines_original_idx on private.direct_purchase_return_lines(purchase_line_id);
create table private.direct_purchase_payments (
 id uuid primary key default gen_random_uuid(),
 purchase_id uuid not null references private.direct_purchases(id),
 business_day_id uuid references public.business_days(id),
 finance_account_id uuid references public.finance_accounts(id),
 amount_minor bigint not null check(amount_minor<>0),
 paid_from text not null check(paid_from in ('CASH','OTHER')),
 actor_employee_id uuid references public.business_employees(id),
 actor_worker_id uuid references public.workers(id),
 actor_name text not null,
 reverses_id uuid unique references private.direct_purchase_payments(id),
 return_id uuid unique references private.direct_purchase_returns(id),
 created_at timestamptz not null default now(),
 check((actor_employee_id is null)<>(actor_worker_id is null)),
 check((amount_minor>0 and reverses_id is null and return_id is null) or (amount_minor<0 and ((reverses_id is not null)<>(return_id is not null)))),
 check((paid_from='CASH' and business_day_id is not null and finance_account_id is not null) or
       (paid_from='OTHER' and finance_account_id is null))
);
create index direct_purchase_payments_purchase_idx on private.direct_purchase_payments(purchase_id,created_at,id);
create index direct_purchase_payments_day_idx on private.direct_purchase_payments(business_day_id,paid_from);
create table private.direct_purchase_commands (
 shop_id uuid not null references public.shops(id),
 command_id text not null check(length(btrim(command_id)) between 1 and 160),
 request jsonb not null,
 purchase_id uuid not null references private.direct_purchases(id),
 primary key(shop_id,command_id)
);
revoke all on private.direct_purchases,private.direct_purchase_lines,private.direct_purchase_payments,private.direct_purchase_commands,private.direct_purchase_returns,private.direct_purchase_return_lines from public,anon,authenticated,service_role;

-- Resolve the real authenticated current session; a caller-supplied actor or
-- shop is never authority, and an unbound/stale/ended session cannot post.
create function private.direct_purchase_worker_v1(p_auth uuid,p_device uuid,p_shop uuid,p_session uuid,p_worker uuid)
returns table(business_id uuid,business_day_id uuid,actor_name text)
language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop::text,0));
 return query
 select bs.business_id,bd.id,w.display_name
 from public.devices d join public.shop_memberships sm on sm.shop_id=d.shop_id and sm.auth_user_id=d.auth_user_id
 join public.worker_sessions ws on ws.shop_id=d.shop_id and ws.device_id=d.id
 join public.business_days bd on bd.id=ws.business_day_id and bd.shop_id=ws.shop_id
 join public.workers w on w.id=ws.worker_id and w.shop_id=ws.shop_id
 join public.business_shops bs on bs.shop_id=d.shop_id
 where d.id=p_device and d.shop_id=p_shop and d.auth_user_id=p_auth and d.active
 and sm.active and sm.role='OPERATIONS_DEVICE'
 and ws.id=p_session and ws.worker_id=p_worker and ws.ended_at is null and w.active
 and bd.status='OPEN' for update of ws;
 if not found then raise exception 'TUX_DIRECT_PURCHASE_WORKER_NOT_AUTHORIZED';end if;
end $$;

-- A till payment is neither an editable expense nor consumption COGS.
-- Use the configured cash ledger account and a unique immutable payment effect.
create function private.direct_purchase_cash_account_v1(p_business uuid,p_shop uuid)
returns uuid language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_account uuid;v_count bigint;
begin
 select count(distinct a.id),(array_agg(distinct a.id))[1] into v_count,v_account
 from public.payment_method_finance_accounts m join public.payment_methods pm on pm.shop_id=m.shop_id and pm.id=m.payment_method_id
 join public.finance_accounts a on a.business_id=m.business_id and a.id=m.finance_account_id
 where m.business_id=p_business and m.shop_id=p_shop and m.active and pm.active and pm.logic_type='CASH'
 and a.active and a.account_type='CASH' and (a.shop_id is null or a.shop_id=p_shop);
 if v_count=0 then
  select count(*),(array_agg(a.id))[1] into v_count,v_account from public.finance_accounts a
  where a.business_id=p_business and a.shop_id=p_shop and a.active and a.account_type='CASH';
 end if;
 if v_count<>1 then return null;end if;
 return v_account;
end $$;

create function private.direct_purchase_payment_v1(
 p_purchase private.direct_purchases,p_employee uuid,p_worker uuid,p_name text,p_day uuid,
 p_amount bigint,p_paid_from text,p_account uuid,p_reverse uuid,p_return uuid default null
) returns void language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare v_id uuid:=gen_random_uuid();v_fingerprint text;
begin
 insert into private.direct_purchase_payments(id,purchase_id,business_day_id,finance_account_id,amount_minor,paid_from,
 actor_employee_id,actor_worker_id,actor_name,reverses_id,return_id)
 values(v_id,p_purchase.id,p_day,p_account,p_amount,p_paid_from,p_employee,p_worker,p_name,p_reverse,p_return);
 if p_account is not null then
  v_fingerprint:=encode(extensions.digest(convert_to(jsonb_build_array(p_purchase.id,v_id,p_amount,p_paid_from,p_reverse)::text,'UTF8'),'sha256'),'hex');
  insert into public.finance_movements(business_id,shop_id,finance_account_id,movement_type,amount_minor,command_id,command_effect,request_fingerprint,
      actor_employee_id,actor_worker_id,source_kind,source_id,source_effect)
  values(p_purchase.business_id,p_purchase.shop_id,p_account,case when p_amount>0 then 'PAY_OUT' else 'PAY_IN' end,-p_amount,
     'direct-purchase:'||v_id,'PRIMARY',v_fingerprint,p_employee,p_worker,'DIRECT_PURCHASE_PAYMENT',v_id::text,'PRIMARY');
 end if;
end $$;

create function private.direct_purchase_command_v1(
 p_business uuid,p_shop uuid,p_employee uuid,p_worker uuid,p_name text,p_owner boolean,p_day uuid,p_payload jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare
 v_type text:=p_payload->>'type';v_command text:=p_payload->>'commandId';v_req jsonb;
 v_existing private.direct_purchase_commands%rowtype;
 v_purchase private.direct_purchases%rowtype;
 v_payment private.direct_purchase_payments%rowtype;
 v_line private.direct_purchase_lines%rowtype;
 v_input jsonb;v_lines jsonb:='[]';v_item public.inventory_items%rowtype;v_supplier public.suppliers%rowtype;
 v_uuid uuid;v_factor bigint;v_qty bigint;v_base numeric;v_cost bigint;v_base_cost numeric;v_line_total numeric;
 v_total bigint:=0;v_paid bigint;v_from text;v_account uuid;v_day uuid:=p_day;v_reason text;
 v_on_hand bigint;v_available bigint;v_now_cost numeric;v_new_cost numeric;v_move uuid;
 v_return_id uuid;v_returned bigint;v_return_qty bigint;v_return_total bigint:=0;v_refund bigint;v_prior_qty bigint;
begin
 if v_type is null or v_type not in ('purchase.create','purchase.pay','purchase.cancel','purchase.return') or v_command is null or length(btrim(v_command)) not between 1 and 160
 or jsonb_typeof(p_payload) is distinct from 'object' or ((p_employee is null)=(p_worker is null))
 then return jsonb_build_object('ok',false,'code','purchase_invalid');end if;
 if v_type<>'purchase.create' and not coalesce(p_owner,false) then return jsonb_build_object('ok',false,'code','owner_required');end if;
 -- All mutations, including admin vs Operations retries, share one authoritative
 -- command scope; exact retry sees previous result before checking stale balances.
 v_req:=jsonb_build_object('employee',p_employee,'worker',p_worker,'payload',p_payload-'sessionId');
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||p_shop::text,0));
 perform pg_advisory_xact_lock(hashtextextended('tux-direct-purchase:'||p_shop::text,0));
 select * into v_existing from private.direct_purchase_commands c where c.shop_id=p_shop and c.command_id=v_command;
 if found then
  if v_existing.request<>v_req then return jsonb_build_object('ok',false,'code','idempotency_conflict');end if;
  return jsonb_build_object('ok',true,'purchaseId',v_existing.purchase_id,'idempotentReplay',true);
 end if;
 -- Till effects must belong to a real open day. Lock before stock locks; the
 -- same lock also serializes against the trusted closing path.
 if v_day is null then
  select d.id into v_day from public.business_days d where d.shop_id=p_shop and d.status='OPEN' for update;
 else
  perform 1 from public.business_days d where d.id=v_day and d.shop_id=p_shop and d.status='OPEN' for update;
  if not found then return jsonb_build_object('ok',false,'code','business_day_not_open');end if;
 end if;

 if v_type='purchase.create' then
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' then return jsonb_build_object('ok',false,'code','purchase_invalid');end if;
  if jsonb_array_length(p_payload->'lines') not between 1 and 100
   or length(coalesce(p_payload->>'note',''))>500
  then return jsonb_build_object('ok',false,'code','purchase_invalid');end if;
  if p_payload->>'supplierId' is not null then
   select * into v_supplier from public.suppliers where id=(p_payload->>'supplierId')::uuid and business_id=p_business and active for share;
   if not found then return jsonb_build_object('ok',false,'code','supplier_not_found');end if;
  end if;
  -- Lock exact stock item sequence before taking all canonical unit snapshots.
  for v_input in select value from jsonb_array_elements(p_payload->'lines') order by value->>'inventoryItemId' loop
   v_uuid:=(v_input->>'inventoryItemId')::uuid;
   if v_uuid is null or exists(select 1 from jsonb_array_elements(v_lines) x where x->>'inventoryItemId'=v_uuid::text)
   then return jsonb_build_object('ok',false,'code','duplicate_item');end if;
   perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||p_shop::text||':'||v_uuid::text,0));
   select * into v_item from public.inventory_items where id=v_uuid and shop_id=p_shop and active for share;
   if not found then return jsonb_build_object('ok',false,'code','inventory_item_not_found');end if;
   if jsonb_typeof(v_input->'quantityMicros') is distinct from 'number' or jsonb_typeof(v_input->'unitCostMinor') is distinct from 'number'
    or (v_input->>'quantityMicros') !~ '^[0-9]+$' or (v_input->>'unitCostMinor') !~ '^[0-9]+$'
    or length(coalesce(v_input->>'purchaseUnitLabel','')) not between 1 and 120 then
    return jsonb_build_object('ok',false,'code','purchase_line_invalid');
   end if;
   v_qty:=(v_input->>'quantityMicros')::bigint;v_cost:=(v_input->>'unitCostMinor')::bigint;
   if v_qty not between 1 and 9007199254740991 or v_cost not between 0 and 9007199254740991 then
    return jsonb_build_object('ok',false,'code','purchase_line_invalid');end if;
   v_factor:=private.resolve_inventory_unit_factor_v1(p_shop,v_uuid,v_input->>'purchaseUnitLabel');
   if v_factor is null then return jsonb_build_object('ok',false,'code','purchase_unit_conversion_not_found');end if;
   v_base:=v_qty::numeric*v_factor/1000000;
   if v_base<>trunc(v_base) or v_base not between 1 and 9007199254740991 then
    return jsonb_build_object('ok',false,'code','purchase_quantity_inexact');end if;
   v_base_cost:=round(v_cost::numeric*1000000/v_factor,6);
   v_line_total:=round(v_qty::numeric*v_cost/1000000);
   if v_line_total+v_total>9007199254740991 or v_base_cost>=100000000000000::numeric then
    return jsonb_build_object('ok',false,'code','purchase_amount_invalid');end if;
   v_total:=v_total+v_line_total::bigint;
   v_lines:=v_lines||jsonb_build_array(jsonb_build_object('inventoryItemId',v_uuid,'itemName',v_item.name,'unitLabel',v_item.unit_label,
     'purchaseUnitLabel',btrim(v_input->>'purchaseUnitLabel'),'factor',v_factor,'quantity',v_qty,'base',v_base::bigint,
     'unitCost',v_cost,'baseCost',v_base_cost,'total',v_line_total::bigint));
  end loop;
  if p_worker is not null then
   if p_payload ? 'paidAmountMinor' then return jsonb_build_object('ok',false,'code','owner_required');end if;
   v_paid:=v_total;
  else
   if jsonb_typeof(p_payload->'paidAmountMinor') is distinct from 'number'
    or (p_payload->>'paidAmountMinor') !~ '^[0-9]+$' then return jsonb_build_object('ok',false,'code','purchase_amount_invalid');end if;
   v_paid:=(p_payload->>'paidAmountMinor')::bigint;
  end if;
  if v_paid<0 or v_paid>v_total then return jsonb_build_object('ok',false,'code','purchase_amount_invalid');end if;
  if v_paid<v_total and not coalesce(p_owner,false) then return jsonb_build_object('ok',false,'code','owner_required');end if;
  if v_paid<v_total and v_supplier.id is null then return jsonb_build_object('ok',false,'code','supplier_required_for_credit');end if;
  v_from:=p_payload->>'paidFrom';
  if v_paid>0 and (v_from is null or v_from not in ('CASH','OTHER')) then return jsonb_build_object('ok',false,'code','payment_source_required');end if;
  if v_paid>0 and v_from='CASH' then
   if v_day is null then return jsonb_build_object('ok',false,'code','business_day_not_open');end if;
   v_account:=private.direct_purchase_cash_account_v1(p_business,p_shop);
   if v_account is null then return jsonb_build_object('ok',false,'code','cash_account_required');end if;
  end if;
  insert into private.direct_purchases(business_id,shop_id,supplier_id,supplier_name,actor_employee_id,actor_worker_id,actor_name,note,total_minor)
  values(p_business,p_shop,v_supplier.id,v_supplier.name,p_employee,p_worker,p_name,nullif(btrim(p_payload->>'note'),''),v_total) returning * into v_purchase;
  for v_input in select value from jsonb_array_elements(v_lines) loop
   v_uuid:=(v_input->>'inventoryItemId')::uuid;v_base:=(v_input->>'base')::bigint;v_base_cost:=(v_input->>'baseCost')::numeric;
   select on_hand_micros into v_on_hand from private.inventory_balance_v1(p_shop,v_uuid);
   select weighted_unit_cost_minor into v_now_cost from public.inventory_cost_state where shop_id=p_shop and inventory_item_id=v_uuid for update;
   v_new_cost:=case when v_on_hand<=0 then v_base_cost else
    (v_on_hand::numeric*coalesce(v_now_cost,0)+v_base*v_base_cost)/(v_on_hand+v_base) end;
   if v_on_hand::numeric+v_base>9007199254740991 then raise exception 'TUX_DIRECT_PURCHASE_INVALID';end if;
   v_move:=gen_random_uuid();
   insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,
      worker_id,order_id,compensates_movement_id,idempotency_key,admin_employee_id,source_kind,command_id,unit_cost_minor,created_at)
   values(v_move,p_shop,v_day,v_uuid,'PURCHASE_RECEIPT',v_base::bigint,0,p_worker,null,null,
     'direct-purchase:'||v_purchase.id||':'||v_uuid,p_employee,case when p_worker is null then 'ADMIN' else 'OPERATIONS' end,v_command,v_base_cost,now());
   insert into public.inventory_cost_state(shop_id,inventory_item_id,weighted_unit_cost_minor,version)
     values(p_shop,v_uuid,v_new_cost,1) on conflict(shop_id,inventory_item_id) do update
     set weighted_unit_cost_minor=excluded.weighted_unit_cost_minor,version=public.inventory_cost_state.version+1,updated_at=now();
   insert into private.direct_purchase_lines(purchase_id,inventory_item_id,item_name,unit_label,purchase_unit_label,factor_micros,quantity_micros,
      base_micros,unit_cost_minor,base_unit_cost_minor,total_minor,movement_id)
   values(v_purchase.id,v_uuid,v_input->>'itemName',v_input->>'unitLabel',v_input->>'purchaseUnitLabel',(v_input->>'factor')::bigint,
     (v_input->>'quantity')::bigint,v_base::bigint,(v_input->>'unitCost')::bigint,v_base_cost,(v_input->>'total')::bigint,v_move);
  end loop;
  if v_paid>0 then perform private.direct_purchase_payment_v1(v_purchase,p_employee,p_worker,p_name,v_day,v_paid,v_from,v_account,null);end if;
 else
  select * into v_purchase from private.direct_purchases where id=(p_payload->>'purchaseId')::uuid and business_id=p_business and shop_id=p_shop for update;
  if not found then return jsonb_build_object('ok',false,'code','purchase_not_found');end if;
  if v_purchase.cancelled_at is not null then return jsonb_build_object('ok',false,'code','purchase_cancelled');end if;
  select coalesce(sum(amount_minor),0) into v_paid from private.direct_purchase_payments where purchase_id=v_purchase.id;
  select coalesce(sum(total_minor),0) into v_returned from private.direct_purchase_returns where purchase_id=v_purchase.id;
  if v_type='purchase.pay' then
   if jsonb_typeof(p_payload->'amountMinor') is distinct from 'number' or (p_payload->>'amountMinor') !~ '^[0-9]+$'
   then return jsonb_build_object('ok',false,'code','purchase_amount_invalid');end if;
   v_qty:=(p_payload->>'amountMinor')::bigint;v_from:=p_payload->>'paidFrom';
   if v_qty<=0 or v_qty>v_purchase.total_minor-v_returned-v_paid then return jsonb_build_object('ok',false,'code','payment_exceeds_outstanding');end if;
   if v_from is null or v_from not in ('CASH','OTHER') then return jsonb_build_object('ok',false,'code','payment_source_required');end if;
   if v_from='CASH' then
    if v_day is null then return jsonb_build_object('ok',false,'code','business_day_not_open');end if;
    v_account:=private.direct_purchase_cash_account_v1(p_business,p_shop);
    if v_account is null then return jsonb_build_object('ok',false,'code','cash_account_required');end if;
   end if;
   perform private.direct_purchase_payment_v1(v_purchase,p_employee,p_worker,p_name,v_day,v_qty,v_from,v_account,null);
  elsif v_type='purchase.return' then
   v_reason:=nullif(btrim(p_payload->>'reason'),'');
   if v_reason is null or length(v_reason)>500 or jsonb_typeof(p_payload->'lines') is distinct from 'array' then
    return jsonb_build_object('ok',false,'code','return_invalid');end if;
   if jsonb_array_length(p_payload->'lines') not between 1 and 100 then return jsonb_build_object('ok',false,'code','return_invalid');end if;
   -- Original line snapshots are authoritative, including archived item or conversion.
   for v_input in select x.value from jsonb_array_elements(p_payload->'lines') x
    left join private.direct_purchase_lines l on l.id=(x.value->>'lineId')::uuid and l.purchase_id=v_purchase.id
    order by l.inventory_item_id,l.id loop
    v_uuid:=(v_input->>'lineId')::uuid;
    if v_uuid is null or exists(select 1 from jsonb_array_elements(v_lines) x where x->>'lineId'=v_uuid::text) then
      return jsonb_build_object('ok',false,'code','return_invalid');end if;
    select * into v_line from private.direct_purchase_lines where id=v_uuid and purchase_id=v_purchase.id;
    if not found then return jsonb_build_object('ok',false,'code','purchase_line_not_found');end if;
    if jsonb_typeof(v_input->'quantityMicros') is distinct from 'number' or (v_input->>'quantityMicros') !~ '^[0-9]+$' then
      return jsonb_build_object('ok',false,'code','return_quantity_invalid');end if;
    v_return_qty:=(v_input->>'quantityMicros')::bigint;
    select coalesce(sum(quantity_micros),0) into v_prior_qty from private.direct_purchase_return_lines where purchase_line_id=v_line.id;
    if v_return_qty<=0 or v_return_qty>v_line.quantity_micros-v_prior_qty then return jsonb_build_object('ok',false,'code','return_exceeds_quantity');end if;
    v_base:=v_return_qty::numeric*v_line.factor_micros/1000000;
    if v_base<>trunc(v_base) or v_base<1 then return jsonb_build_object('ok',false,'code','purchase_quantity_inexact');end if;
    perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||p_shop::text||':'||v_line.inventory_item_id::text,0));
    select available_micros,on_hand_micros into v_available,v_on_hand from private.inventory_balance_v1(p_shop,v_line.inventory_item_id);
    if v_available<v_base then return jsonb_build_object('ok',false,'code','insufficient_stock');end if;
    select weighted_unit_cost_minor into v_now_cost from public.inventory_cost_state where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id for update;
    if v_on_hand>v_base and v_on_hand::numeric*coalesce(v_now_cost,0)<v_base*v_line.base_unit_cost_minor then
      return jsonb_build_object('ok',false,'code','purchase_return_cost_conflict');end if;
    v_line_total:=round((v_prior_qty::numeric+v_return_qty)*v_line.unit_cost_minor/1000000)-round(v_prior_qty::numeric*v_line.unit_cost_minor/1000000);
    v_return_total:=v_return_total+v_line_total::bigint;
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('lineId',v_uuid,'quantity',v_return_qty,'base',v_base::bigint,'total',v_line_total::bigint));
   end loop;
   v_refund:=greatest(0,v_return_total-(v_purchase.total_minor-v_returned-v_paid));
   v_from:=p_payload->>'refundFrom';
   if v_refund>0 and (v_from is null or v_from not in ('CASH','OTHER')) then return jsonb_build_object('ok',false,'code','refund_source_required');end if;
   if v_refund=0 and v_from is not null then return jsonb_build_object('ok',false,'code','refund_not_required');end if;
   if v_refund>0 and v_from='CASH' then
    if v_day is null then return jsonb_build_object('ok',false,'code','business_day_not_open');end if;
    v_account:=private.direct_purchase_cash_account_v1(p_business,p_shop);
    if v_account is null then return jsonb_build_object('ok',false,'code','cash_account_required');end if;
   end if;
   insert into private.direct_purchase_returns(purchase_id,actor_employee_id,actor_name,reason,total_minor,refund_minor)
   values(v_purchase.id,p_employee,p_name,v_reason,v_return_total,v_refund) returning id into v_return_id;
   for v_input in select value from jsonb_array_elements(v_lines) loop
    select * into v_line from private.direct_purchase_lines where id=(v_input->>'lineId')::uuid and purchase_id=v_purchase.id;
    v_base:=(v_input->>'base')::bigint;
    select on_hand_micros into v_on_hand from private.inventory_balance_v1(p_shop,v_line.inventory_item_id);
    select weighted_unit_cost_minor into v_now_cost from public.inventory_cost_state where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id for update;
    v_new_cost:=case when v_on_hand=v_base then 0 else
      (v_on_hand::numeric*coalesce(v_now_cost,0)-v_base*v_line.base_unit_cost_minor)/(v_on_hand-v_base) end;
    v_move:=gen_random_uuid();
    insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,
      worker_id,order_id,compensates_movement_id,idempotency_key,admin_employee_id,source_kind,command_id,unit_cost_minor,created_at)
    values(v_move,p_shop,v_day,v_line.inventory_item_id,'PURCHASE_RETURN',-v_base::bigint,0,null,null,null,
      'direct-purchase-return:'||v_return_id||':'||v_line.id,p_employee,'ADMIN',v_command,
      case when v_on_hand=v_base then coalesce(v_now_cost,0) else v_line.base_unit_cost_minor end,now());
    update public.inventory_cost_state set weighted_unit_cost_minor=v_new_cost,version=version+1,updated_at=now()
      where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id;
    insert into private.direct_purchase_return_lines(return_id,purchase_line_id,quantity_micros,base_micros,total_minor,movement_id)
    values(v_return_id,v_line.id,(v_input->>'quantity')::bigint,v_base::bigint,(v_input->>'total')::bigint,v_move);
   end loop;
   if v_refund>0 then perform private.direct_purchase_payment_v1(v_purchase,p_employee,null,p_name,v_day,-v_refund,v_from,v_account,null,v_return_id);end if;
  else
   if v_returned>0 or exists(select 1 from private.direct_purchase_returns where purchase_id=v_purchase.id) then
    return jsonb_build_object('ok',false,'code','purchase_has_returns');end if;
   v_reason:=nullif(btrim(p_payload->>'reason'),'');
   if v_reason is null or length(v_reason)>500 then return jsonb_build_object('ok',false,'code','cancel_reason_required');end if;
   if v_day is null and exists(select 1 from private.direct_purchase_payments where purchase_id=v_purchase.id and paid_from='CASH')
    then return jsonb_build_object('ok',false,'code','business_day_not_open');end if;
   -- Refuse the entire cancellation if any line is already reserved/consumed
   -- beyond available quantity. Never erase movement or payment history.
   for v_line in select * from private.direct_purchase_lines where purchase_id=v_purchase.id order by inventory_item_id loop
    perform pg_advisory_xact_lock(hashtextextended('tux-inventory:'||p_shop::text||':'||v_line.inventory_item_id::text,0));
    select available_micros,on_hand_micros into v_available,v_on_hand from private.inventory_balance_v1(p_shop,v_line.inventory_item_id);
    if v_available<v_line.base_micros then return jsonb_build_object('ok',false,'code','insufficient_stock');end if;
    select weighted_unit_cost_minor into v_now_cost from public.inventory_cost_state where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id for update;
    if v_on_hand>v_line.base_micros and v_on_hand::numeric*coalesce(v_now_cost,0)<v_line.base_micros::numeric*v_line.base_unit_cost_minor
     then return jsonb_build_object('ok',false,'code','purchase_cancellation_cost_conflict');end if;
   end loop;
   for v_line in select * from private.direct_purchase_lines where purchase_id=v_purchase.id order by inventory_item_id loop
    select on_hand_micros into v_on_hand from private.inventory_balance_v1(p_shop,v_line.inventory_item_id);
    select weighted_unit_cost_minor into v_now_cost from public.inventory_cost_state where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id for update;
    v_new_cost:=case when v_on_hand=v_line.base_micros then 0 else
      (v_on_hand::numeric*coalesce(v_now_cost,0)-v_line.base_micros::numeric*v_line.base_unit_cost_minor)/(v_on_hand-v_line.base_micros) end;
    insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,
      worker_id,order_id,compensates_movement_id,idempotency_key,admin_employee_id,source_kind,command_id,unit_cost_minor,created_at)
    values(gen_random_uuid(),p_shop,v_day,v_line.inventory_item_id,'PURCHASE_RETURN',-v_line.base_micros,0,null,null,v_line.movement_id,
      'direct-purchase-cancel:'||v_purchase.id||':'||v_line.inventory_item_id,p_employee,'ADMIN',v_command,
      case when v_on_hand=v_line.base_micros then coalesce(v_now_cost,0) else v_line.base_unit_cost_minor end,now());
    update public.inventory_cost_state set weighted_unit_cost_minor=v_new_cost,version=version+1,updated_at=now()
      where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id;
   end loop;
   for v_payment in select * from private.direct_purchase_payments where purchase_id=v_purchase.id and amount_minor>0 order by created_at,id loop
    -- Reversal uses the original account, never the currently selected account.
    perform private.direct_purchase_payment_v1(v_purchase,p_employee,null,p_name,v_day,-v_payment.amount_minor,v_payment.paid_from,v_payment.finance_account_id,v_payment.id);
   end loop;
   update private.direct_purchases set cancelled_at=now(),cancelled_by=p_employee,cancelled_by_name=p_name,cancel_reason=v_reason where id=v_purchase.id;
  end if;
 end if;
 insert into private.direct_purchase_commands(shop_id,command_id,request,purchase_id) values(p_shop,v_command,v_req,v_purchase.id);
 return jsonb_build_object('ok',true,'purchaseId',v_purchase.id,'idempotentReplay',false);
exception when invalid_text_representation or numeric_value_out_of_range or check_violation then
 return jsonb_build_object('ok',false,'code','purchase_invalid');
end $$;

create function public.admin_direct_purchase_command_v1(p_employee_id uuid,p_shop_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_actor record;v_name text;
begin
 select * into v_actor from public.resolve_admin_authorization_v1(p_employee_id,p_shop_id,'purchasing.manage');
 if not coalesce(v_actor.authorized,false) then raise exception 'TUX_ADMIN_PURCHASING_PERMISSION_REQUIRED';end if;
 select display_name into v_name from public.business_employees where id=p_employee_id and business_id=v_actor.business_id and active for share;
 if v_name is null then raise exception 'TUX_ADMIN_PURCHASING_PERMISSION_REQUIRED';end if;
 return private.direct_purchase_command_v1(v_actor.business_id,p_shop_id,p_employee_id,null,v_name,v_actor.employee_role='OWNER',null,p_payload);
end $$;

create function public.operations_direct_purchase_command_v1(p_auth_user_id uuid,p_device_id uuid,p_shop_id uuid,p_session_id uuid,p_worker_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_actor record;
begin
 select * into v_actor from private.direct_purchase_worker_v1(p_auth_user_id,p_device_id,p_shop_id,p_session_id,p_worker_id);
 return private.direct_purchase_command_v1(v_actor.business_id,p_shop_id,null,p_worker_id,v_actor.actor_name,false,v_actor.business_day_id,p_payload);
end $$;

revoke all on function private.direct_purchase_worker_v1(uuid,uuid,uuid,uuid,uuid),private.direct_purchase_cash_account_v1(uuid,uuid),
 private.direct_purchase_payment_v1(private.direct_purchases,uuid,uuid,text,uuid,bigint,text,uuid,uuid,uuid),
 private.direct_purchase_command_v1(uuid,uuid,uuid,uuid,text,boolean,uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.admin_direct_purchase_command_v1(uuid,uuid,jsonb),
 public.operations_direct_purchase_command_v1(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.admin_direct_purchase_command_v1(uuid,uuid,jsonb),
 public.operations_direct_purchase_command_v1(uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;

-- Purchases and item history read from the same authoritative receipts. Legacy
-- receipts are factual purchases with unknown payment state, never invented debt.
create function private.direct_purchase_workspace_v1(
 p_business uuid,p_shop uuid,p_item uuid,p_worker uuid,p_day uuid,p_offset integer,p_purchase_id uuid
) returns jsonb language sql stable security definer set search_path=pg_catalog,public,private as $$
with directory as (
 select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'unitLabel',i.unit_label,'purchaseUnits',
  coalesce((select jsonb_agg(jsonb_build_object('label',q.label,'baseMicrosPerPurchaseUnit',q.factor) order by q.priority,q.label)
    from (
      select distinct on (lower(label)) label,factor,priority from (
        select i.unit_label label,1000000::bigint factor,0 priority
        union all select label,private.inventory_standard_unit_factor_v1(i.unit_label,label),1
          from unnest(array['g','kg','ml','L','piece','half dozen','dozen']) label
        union all select c.purchase_unit_label,c.base_micros_per_purchase_unit,2
          from public.inventory_unit_conversions c where c.shop_id=p_shop and c.inventory_item_id=i.id and c.active
      ) q0 where factor is not null order by lower(label),priority
    ) q),'[]'::jsonb)) order by i.name,i.id),'[]'::jsonb) rows
 from public.inventory_items i where i.shop_id=p_shop and i.active
), contacts as (
 select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'businessId',s.business_id,'name',s.name,'contactName',s.contact_name,
    'phone',s.phone,'email',s.email,'active',s.active,'version',s.version) order by s.name,s.id),'[]'::jsonb) rows
 from public.suppliers s where s.business_id=p_business and s.active
), all_ids as (
 select p.id,p.created_at,false legacy
 from private.direct_purchases p where p.business_id=p_business and p.shop_id=p_shop
   and (p_purchase_id is null or p.id=p_purchase_id)
   and (p_worker is null or p.actor_worker_id=p_worker)
   and (p_item is null or exists(select 1 from private.direct_purchase_lines l where l.purchase_id=p.id and l.inventory_item_id=p_item))
 union all
 select r.id,r.received_at,true legacy
 from public.purchase_receipts r join public.purchase_orders po on po.id=r.purchase_order_id and po.shop_id=r.shop_id
 where po.business_id=p_business and r.shop_id=p_shop and p_worker is null
   and (p_purchase_id is null or r.id=p_purchase_id)
   and (p_item is null or exists(select 1 from public.purchase_receipt_lines l where l.purchase_receipt_id=r.id and l.inventory_item_id=p_item))
), selected as (
 select * from all_ids order by created_at desc,id offset p_offset limit 501
), page as (
 select * from selected order by created_at desc,id limit 500
), records as (
 select ids.created_at,ids.id,
 jsonb_build_object('id',p.id,'shopId',p.shop_id,'supplierId',p.supplier_id,'supplierName',p.supplier_name,
  'actorId',coalesce(p.actor_employee_id,p.actor_worker_id),'actorName',p.actor_name,
  'actorKind',case when p.actor_worker_id is null then 'ADMIN' else 'OPERATIONS' end,
  'createdAt',p.created_at,'reference',null,'note',p.note,'status',case when p.cancelled_at is null then 'RECORDED' else 'CANCELLED' end,
  'totalMinor',p.total_minor,'returnedMinor',coalesce((select sum(total_minor) from private.direct_purchase_returns where purchase_id=p.id),0),
  'paidMinor',coalesce((select sum(amount_minor) from private.direct_purchase_payments where purchase_id=p.id and (p.cancelled_at is null or amount_minor>0)),0),
  'outstandingMinor',case when p.cancelled_at is null then p.total_minor-coalesce((select sum(total_minor) from private.direct_purchase_returns where purchase_id=p.id),0)-coalesce((select sum(amount_minor) from private.direct_purchase_payments where purchase_id=p.id),0) else 0 end,
  'cancelledAt',p.cancelled_at,'cancelledByName',p.cancelled_by_name,'cancelReason',p.cancel_reason,'paymentKnown',true,
  'lines',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'inventoryItemId',l.inventory_item_id,'itemName',l.item_name,'unitLabel',l.unit_label,
    'purchaseUnitLabel',l.purchase_unit_label,'baseMicrosPerPurchaseUnit',l.factor_micros,'quantityMicros',l.quantity_micros,'returnedQuantityMicros',coalesce((select sum(quantity_micros) from private.direct_purchase_return_lines where purchase_line_id=l.id),0),
    'baseQuantityMicros',l.base_micros,'unitCostMinor',l.unit_cost_minor,'baseUnitCostMinor',l.base_unit_cost_minor,'totalMinor',l.total_minor)
    order by l.item_name,l.id) from private.direct_purchase_lines l where l.purchase_id=p.id),'[]'::jsonb),
  'returns',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'actorName',r.actor_name,'createdAt',r.created_at,'reason',r.reason,
     'totalMinor',r.total_minor,'refundMinor',r.refund_minor,'refundFrom',(select paid_from from private.direct_purchase_payments where return_id=r.id),'lines',coalesce((select jsonb_agg(jsonb_build_object('lineId',rl.purchase_line_id,'quantityMicros',rl.quantity_micros,
       'baseQuantityMicros',rl.base_micros,'totalMinor',rl.total_minor) order by rl.id) from private.direct_purchase_return_lines rl where rl.return_id=r.id),'[]'::jsonb)) order by r.created_at,r.id)
    from private.direct_purchase_returns r where r.purchase_id=p.id),'[]'::jsonb),
  'payments',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'amountMinor',a.amount_minor,'paidFrom',a.paid_from,'actorName',a.actor_name,
    'createdAt',a.created_at) order by a.created_at,a.id) from private.direct_purchase_payments a where a.purchase_id=p.id),'[]'::jsonb)) record
 from page ids join private.direct_purchases p on p.id=ids.id and not ids.legacy
 union all
 select ids.created_at,ids.id,
 jsonb_build_object('id',r.id,'shopId',r.shop_id,'supplierId',r.supplier_id,'supplierName',s.name,
  'actorId',r.received_by_employee_id,'actorName',e.display_name,'actorKind','ADMIN','createdAt',r.received_at,'reference',coalesce(r.supplier_reference,po.reference),
  'note','Legacy receipt; payment not recorded','status','RECORDED','legacy',true,'paymentKnown',false,
  'totalMinor',coalesce((select sum(round(l.received_purchase_units_micros::numeric*l.purchase_unit_cost_minor/1000000)) from public.purchase_receipt_lines l where l.purchase_receipt_id=r.id),0),
  'paidMinor',null,'outstandingMinor',null,'cancelledAt',null,'cancelledByName',null,'cancelReason',null,
  'lines',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'inventoryItemId',l.inventory_item_id,'itemName',i.name,'unitLabel',i.unit_label,
    'purchaseUnitLabel',pol.purchase_unit_label,'baseMicrosPerPurchaseUnit',pol.base_micros_per_purchase_unit,
    'quantityMicros',l.received_purchase_units_micros,'baseQuantityMicros',l.received_base_micros,'unitCostMinor',l.purchase_unit_cost_minor,'baseUnitCostMinor',l.unit_cost_minor,
    'totalMinor',round(l.received_purchase_units_micros::numeric*l.purchase_unit_cost_minor/1000000))
    order by i.name,l.id) from public.purchase_receipt_lines l
    join public.purchase_order_lines pol on pol.id=l.purchase_order_line_id
    join public.inventory_items i on i.id=l.inventory_item_id where l.purchase_receipt_id=r.id),'[]'::jsonb),
  'payments','[]'::jsonb) record
 from page ids join public.purchase_receipts r on r.id=ids.id and ids.legacy
 join public.purchase_orders po on po.id=r.purchase_order_id join public.suppliers s on s.id=r.supplier_id
 join public.business_employees e on e.id=r.received_by_employee_id
), day_totals as (
 select coalesce(sum(a.amount_minor),0) total,coalesce(sum(a.amount_minor) filter(where a.paid_from='CASH'),0) cash
 from private.direct_purchase_payments a join private.direct_purchases p on p.id=a.purchase_id
 where p.shop_id=p_shop and p.business_id=p_business and a.business_day_id=p_day
)
select jsonb_build_object('shopId',p_shop,'inventoryItems',(select rows from directory),'suppliers',(select rows from contacts),
 'purchases',coalesce((select jsonb_agg(record order by created_at desc,id) from records),'[]'::jsonb),
 'supplierBalances',case when p_worker is null then coalesce((select jsonb_agg(jsonb_build_object('supplierId',b.supplier_id,'outstandingMinor',b.balance)) from (select p.supplier_id,sum(p.total_minor-coalesce((select sum(total_minor) from private.direct_purchase_returns where purchase_id=p.id),0)-coalesce((select sum(a.amount_minor) from private.direct_purchase_payments a where a.purchase_id=p.id),0)) balance from private.direct_purchases p where p.shop_id=p_shop and p.business_id=p_business and p.cancelled_at is null and p.supplier_id is not null group by p.supplier_id) b),'[]'::jsonb) else '[]'::jsonb end,
 'truncated',(select count(*)>500 from selected),'nextOffset',case when (select count(*)>500 from selected) then p_offset+500 end,'businessDayId',p_day,'purchasePaymentsMinor',(select total from day_totals),'purchaseCashPaymentsMinor',(select cash from day_totals));
$$;

create function public.admin_direct_purchase_workspace_v1(p_employee_id uuid,p_shop_id uuid,p_inventory_item_id uuid default null,p_offset integer default 0,p_purchase_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_business uuid;v_day uuid;
begin
 v_business:=private.admin_purchasing_authority_v1(p_employee_id,p_shop_id,'purchasing.view');
 select id into v_day from public.business_days where shop_id=p_shop_id and status='OPEN';
 return private.direct_purchase_workspace_v1(v_business,p_shop_id,p_inventory_item_id,null,v_day,greatest(0,p_offset),p_purchase_id);
end $$;

create function public.operations_direct_purchase_workspace_v1(p_auth_user_id uuid,p_device_id uuid,p_shop_id uuid,p_session_id uuid,p_worker_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_actor record;
begin
 select * into v_actor from private.direct_purchase_worker_v1(p_auth_user_id,p_device_id,p_shop_id,p_session_id,p_worker_id);
 return private.direct_purchase_workspace_v1(v_actor.business_id,p_shop_id,null,p_worker_id,v_actor.business_day_id,0,null);
end $$;
revoke all on function private.direct_purchase_workspace_v1(uuid,uuid,uuid,uuid,uuid,integer,uuid) from public,anon,authenticated,service_role;
revoke all on function public.admin_direct_purchase_workspace_v1(uuid,uuid,uuid,integer,uuid),public.operations_direct_purchase_workspace_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_direct_purchase_workspace_v1(uuid,uuid,uuid,integer,uuid),public.operations_direct_purchase_workspace_v1(uuid,uuid,uuid,uuid,uuid) to service_role;

-- Deleting a supplier contact never removes financial history or an outstanding debt.
create function private.prevent_direct_purchase_supplier_archive_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
begin
 if old.active and not new.active and exists(
   select 1 from private.direct_purchases p
   where p.supplier_id=old.id and p.cancelled_at is null
     and p.total_minor-coalesce((select sum(total_minor) from private.direct_purchase_returns where purchase_id=p.id),0)>coalesce((select sum(a.amount_minor) from private.direct_purchase_payments a where a.purchase_id=p.id),0)
 ) then raise exception 'TUX_SUPPLIER_HAS_OUTSTANDING_PURCHASES'; end if;
 return new;
end $$;
revoke all on function private.prevent_direct_purchase_supplier_archive_v1() from public,anon,authenticated,service_role;
create trigger direct_purchase_supplier_archive_guard before update of active on public.suppliers
for each row execute function private.prevent_direct_purchase_supplier_archive_v1();

-- Freeze canonical close under the same advisory lock used by purchase writes.
-- Old standalone devices can still close days that never had purchase payments.
-- If any payment was posted (even a payment/refund netting to zero), an exact
-- projection is required. A stale local outbox close remains an explicit conflict.
create function private.direct_purchase_close_projection_guard_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare v_day uuid;v_projection jsonb;v_total numeric;v_cash numeric;v_count bigint;
begin
 if new.event_type<>'BUSINESS_DAY_CLOSED' then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('tux:business_day:'||new.shop_id::text,0));
 v_day:=(new.envelope_json->>'businessDayId')::uuid;
 v_projection:=new.envelope_json->'payload'->'purchaseProjection';
 select count(*),coalesce(sum(a.amount_minor),0),coalesce(sum(a.amount_minor) filter(where a.paid_from='CASH'),0)
 into v_count,v_total,v_cash
 from private.direct_purchase_payments a join private.direct_purchases p on p.id=a.purchase_id
 where a.business_day_id=v_day and p.shop_id=new.shop_id;
 if v_projection is null and v_count=0 then return new;end if;
 if jsonb_typeof(v_projection) is distinct from 'object' or jsonb_typeof(v_projection->'totalMinor') is distinct from 'number'
 or jsonb_typeof(v_projection->'cashMinor') is distinct from 'number'
 or (v_projection->>'totalMinor')::numeric is distinct from v_total
 or (v_projection->>'cashMinor')::numeric is distinct from v_cash then
  raise exception 'TUX_BUSINESS_DAY_PURCHASE_PROJECTION_STALE';
 end if;
 return new;
end $$;
revoke all on function private.direct_purchase_close_projection_guard_v1() from public,anon,authenticated,service_role;
create trigger direct_purchase_close_projection_guard before insert on public.operations_sync_event_receipts
for each row execute function private.direct_purchase_close_projection_guard_v1();

-- Use the authoritative purchase payment day rather than device-clock report bounds.
-- Preserve all other finance source classifications and actor attribution.
create or replace function private.plan7_classified_movement_totals_v1(
 p_business_id uuid,p_shop_id uuid,p_business_day_id uuid
) returns jsonb language sql stable security definer
set search_path=pg_catalog,public,private as $$
with bounds as (
 select started_at, coalesce(ended_at,now()) as end_at
 from public.business_days
 where id=p_business_day_id and shop_id=p_shop_id
),
events as (
 select m.movement_type,m.amount_minor,a.account_type,
   m.command_id like 'plan7:%' and exists(
     select 1 from public.admin_audit_events ae
     where ae.business_id=m.business_id and ae.shop_id=m.shop_id
       and ae.action_type='FINANCE_BANK_DEPOSIT'
       and m.command_id='plan7:'||ae.entity_id
   ) as is_deposit
 from public.finance_movements m
 join public.finance_accounts a
   on a.id=m.finance_account_id and a.business_id=m.business_id
 left join private.direct_purchase_payments purchase_payment
   on m.source_kind='DIRECT_PURCHASE_PAYMENT' and m.source_id=purchase_payment.id::text
 cross join bounds d
 where m.business_id=p_business_id and m.shop_id=p_shop_id
   and ((m.source_kind='DIRECT_PURCHASE_PAYMENT' and purchase_payment.business_day_id=p_business_day_id)
   or (m.source_kind is distinct from 'DIRECT_PURCHASE_PAYMENT' and m.created_at>=d.started_at and m.created_at<d.end_at))
)
select jsonb_build_object(
 'openingFloatMinor',coalesce(sum(amount_minor) filter(
    where movement_type='OPENING_FLOAT' and account_type='CASH'),0),
 'cashPayInsMinor',coalesce(sum(amount_minor) filter(
    where movement_type='PAY_IN' and account_type='CASH'),0),
 'cashPayOutsMinor',coalesce(sum(-amount_minor) filter(
    where movement_type='PAY_OUT' and account_type='CASH'),0),
 'cashExpensesMinor',coalesce(sum(-amount_minor) filter(
    where movement_type='EXPENSE' and account_type='CASH'),0),
 'bankDepositsMinor',coalesce(sum(-amount_minor) filter(
    where movement_type='TRANSFER_OUT' and is_deposit),0),
 'transfersOutMinor',coalesce(sum(-amount_minor) filter(
    where movement_type='TRANSFER_OUT' and not is_deposit),0),
 'transfersInMinor',coalesce(sum(amount_minor) filter(
    where movement_type='TRANSFER_IN' and not is_deposit),0)
) from events;
$$;
create or replace function private.plan7_drawer_facts_v1(
 p_business_id uuid,p_shop_id uuid,p_business_day_id uuid,p_worker_id uuid)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare v_day public.business_days%rowtype; v_sales bigint;v_refunds bigint;v_adjustments bigint;v_opening bigint;
begin
 select * into v_day from public.business_days d
 where d.id=p_business_day_id and d.shop_id=p_shop_id;
 if not found then return jsonb_build_object('ok',false); end if;
 select coalesce(sum(p.allocated_minor),0) into v_sales
 from public.payments p join public.orders o
 on o.id=p.order_id and o.shop_id=p.shop_id
 where o.shop_id=p_shop_id and o.business_day_id=p_business_day_id
 and o.operator_worker_id=p_worker_id and p.logic_type_snapshot='CASH';
 select coalesce(sum(r.amount_minor),0) into v_refunds
 from public.admin_order_refunds r
 join public.payments p on p.id=r.payment_id and p.shop_id=r.shop_id
 join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
 where r.business_id=p_business_id and r.state='POSTED'
 and r.shop_id=p_shop_id and o.business_day_id=p_business_day_id
 and o.operator_worker_id=p_worker_id and p.logic_type_snapshot='CASH';
 select coalesce(sum(fm.amount_minor),0),
 count(*) filter(where fm.movement_type='OPENING_FLOAT')
 into v_adjustments,v_opening
 from public.finance_movements fm
 join public.finance_accounts a on a.id=fm.finance_account_id and a.business_id=fm.business_id
 left join private.direct_purchase_payments purchase_payment
 on fm.source_kind='DIRECT_PURCHASE_PAYMENT' and fm.source_id=purchase_payment.id::text
 where fm.business_id=p_business_id and fm.shop_id=p_shop_id and
 fm.actor_worker_id=p_worker_id and a.account_type='CASH'
 and fm.movement_type not in ('SALE','REFUND')
 and ((fm.source_kind='DIRECT_PURCHASE_PAYMENT' and purchase_payment.business_day_id=p_business_day_id)
 or (fm.source_kind is distinct from 'DIRECT_PURCHASE_PAYMENT' and fm.created_at>=v_day.started_at
   and fm.created_at<coalesce(v_day.ended_at,now())));
 return jsonb_build_object('ok',true,
 'cashSalesExpectationMinor',v_sales-v_refunds,
 'recordedCashMovementMinor',v_adjustments,
 'openingFloatRecorded',v_opening>0,
 'recordedDrawerExpectationMinor',v_sales-v_refunds+v_adjustments);
end;$$;
