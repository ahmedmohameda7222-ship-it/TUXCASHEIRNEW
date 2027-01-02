-- Backwards-compatible optional exact line total, validated against its rounded unit quote.
-- This changes only the authoritative purchase command arithmetic; original stored rows are untouched.
create or replace function private.direct_purchase_command_v1(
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
   if v_input ? 'totalCostMinor' then
    if jsonb_typeof(v_input->'totalCostMinor') is distinct from 'number' or (v_input->>'totalCostMinor') !~ '^[0-9]+$' then
     return jsonb_build_object('ok',false,'code','purchase_line_invalid');end if;
    v_line_total:=(v_input->>'totalCostMinor')::numeric;
    if v_line_total not between 0 and 9007199254740991 or round(v_line_total*1000000/v_qty)<>v_cost then
     return jsonb_build_object('ok',false,'code','purchase_amount_invalid');end if;
    -- Receipt valuation is based on the exact supplier total, not the rounded display quote.
    v_base_cost:=round(v_line_total*1000000/v_base,6);
   else
    v_base_cost:=round(v_cost::numeric*1000000/v_factor,6);
    v_line_total:=round(v_qty::numeric*v_cost/1000000);
   end if;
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
   v_new_cost:=case when v_on_hand<=0 then v_base_cost when v_now_cost is null then null else
    (v_on_hand::numeric*v_now_cost+v_base*v_base_cost)/(v_on_hand+v_base) end;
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
    if v_on_hand>v_base and v_now_cost is not null and v_on_hand::numeric*v_now_cost<v_base*v_line.base_unit_cost_minor then
      return jsonb_build_object('ok',false,'code','purchase_return_cost_conflict');end if;
    -- Old unit-price lines retain their original cumulative rounding. Exact-total
    -- lines whose rounded unit quote differs allocate the original money proportionally.
    if v_line.total_minor=round(v_line.quantity_micros::numeric*v_line.unit_cost_minor/1000000) then
     v_line_total:=round((v_prior_qty::numeric+v_return_qty)*v_line.unit_cost_minor/1000000)-round(v_prior_qty::numeric*v_line.unit_cost_minor/1000000);
    else
     v_line_total:=round((v_prior_qty::numeric+v_return_qty)*v_line.total_minor/v_line.quantity_micros)-round(v_prior_qty::numeric*v_line.total_minor/v_line.quantity_micros);
    end if;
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
    v_new_cost:=case when v_on_hand=v_base or v_now_cost is null then null else
      (v_on_hand::numeric*v_now_cost-v_base*v_line.base_unit_cost_minor)/(v_on_hand-v_base) end;
    v_move:=gen_random_uuid();
    insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,
      worker_id,order_id,compensates_movement_id,idempotency_key,admin_employee_id,source_kind,command_id,unit_cost_minor,created_at)
    values(v_move,p_shop,v_day,v_line.inventory_item_id,'PURCHASE_RETURN',-v_base::bigint,0,null,null,null,
      'direct-purchase-return:'||v_return_id||':'||v_line.id,p_employee,'ADMIN',v_command,
      case when v_on_hand=v_base then v_now_cost else v_line.base_unit_cost_minor end,now());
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
    if v_on_hand>v_line.base_micros and v_now_cost is not null and v_on_hand::numeric*v_now_cost<v_line.base_micros::numeric*v_line.base_unit_cost_minor
     then return jsonb_build_object('ok',false,'code','purchase_cancellation_cost_conflict');end if;
   end loop;
   for v_line in select * from private.direct_purchase_lines where purchase_id=v_purchase.id order by inventory_item_id loop
    select on_hand_micros into v_on_hand from private.inventory_balance_v1(p_shop,v_line.inventory_item_id);
    select weighted_unit_cost_minor into v_now_cost from public.inventory_cost_state where shop_id=p_shop and inventory_item_id=v_line.inventory_item_id for update;
    v_new_cost:=case when v_on_hand=v_line.base_micros or v_now_cost is null then null else
      (v_on_hand::numeric*v_now_cost-v_line.base_micros::numeric*v_line.base_unit_cost_minor)/(v_on_hand-v_line.base_micros) end;
    insert into public.inventory_movements(id,shop_id,business_day_id,inventory_item_id,movement_type,quantity_delta_micros,reserved_delta_micros,
      worker_id,order_id,compensates_movement_id,idempotency_key,admin_employee_id,source_kind,command_id,unit_cost_minor,created_at)
    values(gen_random_uuid(),p_shop,v_day,v_line.inventory_item_id,'PURCHASE_RETURN',-v_line.base_micros,0,null,null,v_line.movement_id,
      'direct-purchase-cancel:'||v_purchase.id||':'||v_line.inventory_item_id,p_employee,'ADMIN',v_command,
      case when v_on_hand=v_line.base_micros then v_now_cost else v_line.base_unit_cost_minor end,now());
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
revoke all on function private.direct_purchase_command_v1(uuid,uuid,uuid,uuid,text,boolean,uuid,jsonb) from public,anon,authenticated,service_role;
