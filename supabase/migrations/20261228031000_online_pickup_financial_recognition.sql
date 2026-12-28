begin;
-- Modern pickup tender is recognized only on actual collection. Original POS
-- and physical/legacy delivery semantics are unchanged.
create or replace view private.recognized_order_payments_v2 as
select p.*,case when o.snapshot_json ? 'onlinePaymentIntent' then (o.snapshot_json#>>'{onlinePaymentSettlement,settledAt}')::timestamptz when o.delivery_settlement_deferred then o.done_at else o.created_at end recognized_at
from public.payments p join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
where not(o.delivery_settlement_deferred or coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) or o.status='DONE';
revoke all on private.recognized_order_payments_v2 from public,anon,authenticated,service_role;
-- Existing explicit Done undo is a compensated recognition change, never a
-- rewrite of payment facts or a second tender. Restore on subsequent Done.
create table private.online_pickup_payment_settlement_effects(
 payment_id uuid not null references public.payments(id) on delete restrict,
 operational_revision bigint not null,
 finance_movement_id uuid not null unique references public.finance_movements(id) on delete restrict,
 amount_minor bigint not null check(amount_minor<>0),primary key(payment_id,operational_revision)
);
alter table private.online_pickup_payment_settlement_effects enable row level security;
revoke all on private.online_pickup_payment_settlement_effects from public,anon,authenticated,service_role;
create trigger immutable_online_pickup_payment_settlement_effects before update or delete on private.online_pickup_payment_settlement_effects for each row execute function private.prevent_finance_movement_mutation_v1();
create function private.materialize_online_pickup_recognition_change_v1() returns trigger language plpgsql security definer set search_path=pg_catalog,public,private,extensions as $$
declare p public.payments%rowtype; original public.finance_movements%rowtype; net bigint; amount bigint; move uuid; effect text;
begin
 -- Initial collection inserts the immutable payments after status update;
 -- normal payment trigger posts the first SALE with event-time account.
 if not coalesce(old.snapshot_json ? 'onlinePaymentSettlement',false) or old.status=new.status or (old.status<>'DONE' and new.status<>'DONE') then return new;end if;
 if old.status='DONE' and new.status<>'DONE' and exists(select 1 from public.admin_order_refunds r where r.shop_id=new.shop_id and r.order_id=new.id and r.state='POSTED') then raise exception 'TUX_SYNC_ONLINE_PAYMENT_REFUND_CONFLICT';end if;
 for p in select * from public.payments where shop_id=new.shop_id and order_id=new.id and allocated_minor>0 order by id loop
  select * into original from public.finance_movements f where f.shop_id=new.shop_id and f.source_kind='PAYMENT' and f.source_id=p.id::text and f.source_effect='SALE' and f.movement_type='SALE';
  if not found then continue;end if; -- retain already recorded mapping gap
  select original.amount_minor+coalesce(sum(x.amount_minor),0) into net from private.online_pickup_payment_settlement_effects x where x.payment_id=p.id;
  amount:=case when new.status='DONE' then p.allocated_minor-net else -net end;
  if amount=0 then continue;end if;
  move:=gen_random_uuid();effect:=case when amount>0 then 'SALE' else 'REVERSAL' end;
  insert into public.finance_movements(id,business_id,shop_id,finance_account_id,movement_type,amount_minor,command_id,command_effect,request_fingerprint,actor_employee_id,actor_worker_id,source_kind,source_id,source_effect)
  values(move,original.business_id,new.shop_id,original.finance_account_id,case when amount>0 then 'SALE' else 'REFUND' end,amount,'online-pickup-settlement:'||p.id||':'||new.operational_revision,'PRIMARY',encode(extensions.digest(convert_to(jsonb_build_array(new.id,p.id,new.operational_revision,amount,original.finance_account_id)::text,'UTF8'),'sha256'),'hex'),null,original.actor_worker_id,'ONLINE_PICKUP_SETTLEMENT',p.id::text||':'||new.operational_revision::text,effect);
  insert into private.online_pickup_payment_settlement_effects(payment_id,operational_revision,finance_movement_id,amount_minor) values(p.id,new.operational_revision,move,amount);
 end loop;
 return new;
end $$;
revoke all on function private.materialize_online_pickup_recognition_change_v1() from public,anon,authenticated,service_role;
create trigger materialize_online_pickup_recognition_change after update of status on public.orders for each row execute function private.materialize_online_pickup_recognition_change_v1();
create function private.guard_unsettled_online_pickup_refund_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (tg_op='INSERT' or new.state='POSTED') and exists(select 1 from public.orders o where o.shop_id=new.shop_id and o.id=new.order_id and o.snapshot_json ? 'onlinePaymentIntent' and o.status<>'DONE') then raise exception 'TUX_SYNC_ONLINE_PAYMENT_UNSETTLED';end if;
 return new;
end $$;
revoke all on function private.guard_unsettled_online_pickup_refund_v1() from public,anon,authenticated,service_role;
create trigger guard_unsettled_online_pickup_refund before insert or update of state on public.admin_order_refunds for each row execute function private.guard_unsettled_online_pickup_refund_v1();
create or replace function private.simple_sales_facts_v1(p_business uuid,p_shop uuid,p_from date,p_to date)
returns table(order_id uuid,order_no integer,occurred_at timestamptz,amount_minor numeric,paid boolean,status text,fulfillment text,source text)
language sql stable set search_path=pg_catalog,public,private as $$
 select o.id,o.display_order_no,p.recognized_at,p.allocated_minor::numeric,true,o.status,o.order_type_behavior_snapshot,o.source
 from private.recognized_order_payments_v2 p join public.orders o on o.shop_id=p.shop_id and o.id=p.order_id
 where p.shop_id=p_shop and p.allocated_minor>0 and p.recognized_at>=p_from::timestamp at time zone 'Africa/Cairo' and p.recognized_at<(p_to+1)::timestamp at time zone 'Africa/Cairo'
 union all
 select o.id,o.display_order_no,r.created_at,-r.amount_minor::numeric,false,o.status,o.order_type_behavior_snapshot,o.source
 from public.admin_order_refunds r join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
 join private.recognized_order_payments_v2 p on p.shop_id=r.shop_id and p.order_id=r.order_id and p.id=r.payment_id
 where r.business_id=p_business and r.shop_id=p_shop and r.state='POSTED' and r.created_at>=p_from::timestamp at time zone 'Africa/Cairo' and r.created_at<(p_to+1)::timestamp at time zone 'Africa/Cairo';
$$;
revoke all on function private.simple_sales_facts_v1(uuid,uuid,date,date) from public,anon,authenticated,service_role;


create or replace function public.finance_day_report_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_business_day_id uuid
) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,private as $$
declare
  v_business_id uuid;
  v_authorized boolean;
  v_day public.business_days%rowtype;
  v_orders bigint;
  v_gross bigint;
  v_discounts bigint;
  v_tax bigint;
  v_service bigint;
  v_delivery bigint;
  v_pos bigint;
  v_online bigint;
  v_allocated bigint;
  v_refunds bigint;
  v_cash bigint;
  v_cash_refunds bigint;
  v_expenses bigint;
  v_staff_expenses bigint;
  v_bank_fees bigint;
  v_cogs bigint;
  v_missing bigint;
  v_waste bigint;
  v_unmapped bigint;
  v_adjustments bigint;
  v_breakdown jsonb;
  v_reconciliations jsonb;
  v_recon_missing bigint;
begin
  select a.business_id,a.authorized into v_business_id,v_authorized
  from public.resolve_admin_authorization_v1(
    p_actor_employee_id,p_shop_id,'finance.view') a;
  if not coalesce(v_authorized,false) or v_business_id is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  select * into v_day from public.business_days
  where shop_id=p_shop_id and id=p_business_day_id;
  if not found then return jsonb_build_object('ok',false,'code','finance_day_not_found'); end if;

  select count(*),coalesce(sum(o.total_minor) filter(where not (o.delivery_settlement_deferred or coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) or o.status='DONE'),0),coalesce(sum(o.discount_minor) filter(where not (o.delivery_settlement_deferred or coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) or o.status='DONE'),0),
    coalesce(sum(o.tax_minor) filter(where not (o.delivery_settlement_deferred or coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) or o.status='DONE'),0),coalesce(sum(o.service_charge_minor) filter(where not (o.delivery_settlement_deferred or coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) or o.status='DONE'),0),
    coalesce(sum(o.final_delivery_fee_minor) filter(where not (o.delivery_settlement_deferred or coalesce(o.snapshot_json ? 'onlinePaymentIntent',false)) or o.status='DONE'),0),
    count(*) filter(where o.source='POS'),
    count(*) filter(where o.source='ONLINE')
  into v_orders,v_gross,v_discounts,v_tax,v_service,v_delivery,v_pos,v_online
  from public.orders o where o.shop_id=p_shop_id and o.business_day_id=v_day.id;

  select coalesce(sum(p.allocated_minor),0),
    coalesce(sum(p.allocated_minor) filter(where p.logic_type_snapshot='CASH'),0)
  into v_allocated,v_cash
  from private.recognized_order_payments_v2 p join public.orders o
    on o.shop_id=p.shop_id and o.id=p.order_id
  where o.shop_id=p_shop_id and o.business_day_id=v_day.id;

  select coalesce(sum(r.amount_minor),0),
    coalesce(sum(r.amount_minor) filter(where p.logic_type_snapshot='CASH'),0)
  into v_refunds,v_cash_refunds
  from public.admin_order_refunds r
  join public.orders o on o.id=r.order_id and o.shop_id=r.shop_id
  join public.payments p on p.id=r.payment_id and p.shop_id=r.shop_id
  where r.business_id=v_business_id and r.shop_id=p_shop_id
    and o.business_day_id=v_day.id and r.state='POSTED';

  select coalesce(sum(e.amount_minor),0) into v_expenses
  from public.expenses e
  where e.shop_id=p_shop_id and e.business_day_id=v_day.id
    and e.kind='MANUAL' and e.deleted_at is null;

  select coalesce(sum(s.paid_amount_minor),0) into v_staff_expenses
  from public.staff_payment_expense_events s
  where s.business_id=v_business_id and s.shop_id=p_shop_id
    and s.created_at>=v_day.started_at
    and s.created_at<coalesce(v_day.ended_at,now());

  -- Provider fees are expenses, not transfers. Recognize fees on ledger posting
  -- within the business-day window without rewriting settled money movements.
  select coalesce(sum(-fm.amount_minor),0)::bigint into v_bank_fees
  from public.finance_movements fm
  where fm.business_id=v_business_id and fm.shop_id=p_shop_id
    and fm.movement_type='BANK_FEE'
    and fm.created_at>=v_day.started_at
    and fm.created_at<coalesce(v_day.ended_at,now());

  select count(*) filter(where m.unit_cost_minor is null),
    coalesce(round(sum(-m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000)),0)::bigint,
    coalesce(round(sum(
      case when m.movement_type='WASTE'
        then -m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000
        else 0 end
    )),0)::bigint
  into v_missing,v_cogs,v_waste
  from public.inventory_movements m
  where m.shop_id=p_shop_id and m.business_day_id=v_day.id
    and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL','WASTE');
  -- Count distinct paid sales with unverified historical recipe/consumption
  -- coverage, in addition to recorded movements lacking valuation.
  v_missing:=v_missing+(
    select count(*) from public.orders o
    where o.shop_id=p_shop_id and o.business_day_id=v_day.id
      and not (o.status='CANCELLED' and o.cancellation_food_prepared is false)
      and exists(select 1 from private.recognized_order_payments_v2 p where p.shop_id=o.shop_id and p.order_id=o.id and p.allocated_minor>0)
      and private.order_recipe_cost_coverage_missing_v1(o.shop_id,o.id,o.configuration_version)
  );
  -- Waste is an expense-like exception, not consumption COGS.
  select coalesce(round(sum(-m.quantity_delta_micros::numeric*m.unit_cost_minor/1000000)),0)::bigint
  into v_cogs from public.inventory_movements m
  where m.shop_id=p_shop_id and m.business_day_id=v_day.id
    and m.movement_type in ('ORDER_CONSUMPTION','ORDER_CONSUMPTION_REVERSAL');

  select count(*) into v_unmapped
  from private.recognized_order_payments_v2 p
  join public.orders o on o.id=p.order_id and o.shop_id=p.shop_id
  where o.shop_id=p_shop_id and o.business_day_id=v_day.id
    and p.allocated_minor>0 and not exists(
      select 1 from public.finance_movements fm
      where fm.business_id=v_business_id and fm.shop_id=p_shop_id
        and fm.source_kind='PAYMENT' and fm.source_id=p.id::text
        and fm.source_effect='SALE');

  select coalesce(jsonb_object_agg(label,minor), '{}'::jsonb)
  into v_breakdown from (
    select p.payment_method_label_snapshot as label,
      sum(p.allocated_minor)::bigint as minor
    from private.recognized_order_payments_v2 p join public.orders o
      on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=p_shop_id and o.business_day_id=v_day.id
    group by p.payment_method_label_snapshot
  ) breakdown;

  select coalesce(jsonb_agg(jsonb_build_object(
    'cashierWorkerId',r.cashier_worker_id,
    'expectedMinor',r.expected_minor,'actualMinor',r.actual_minor,
    'varianceMinor',r.variance_minor,'reason',r.variance_reason,
    'postedAt',r.posted_at) order by r.posted_at,r.id),'[]'::jsonb)
  into v_reconciliations from public.cashier_reconciliations r
  where r.business_id=v_business_id and r.shop_id=p_shop_id
    and r.business_day_id=v_day.id;

  -- A cashier who handled only opening float or cash movements also requires
  -- a count; not just cash-payment operators. The canonical expectation list
  -- includes each real cash drawer with activity for the Operations day.
  select count(*) into v_recon_missing
  from jsonb_array_elements(
    coalesce(public.finance_cashier_expectations_v1(
      p_actor_employee_id,p_shop_id,v_day.id)->'cashiers','[]'::jsonb)
  ) as c(value)
  where (c.value->>'reconciled')::boolean is distinct from true;

  select coalesce(sum(a.amount_minor),0) into v_adjustments
  from public.financial_adjustments a
  join public.end_day_financial_snapshots z on z.id=a.snapshot_id
  where z.business_id=v_business_id and z.shop_id=p_shop_id
    and z.business_day_id=v_day.id;

  return jsonb_build_object(
    'ok',true,'reportKind','X','shopId',p_shop_id,'businessDayId',v_day.id,
    'businessDayStatus',v_day.status,'startedAt',v_day.started_at,
    'endedAt',v_day.ended_at,'orderCount',v_orders,
    'grossOrderTotalMinor',v_gross,'discountMinor',v_discounts,
    'taxMinor',v_tax,'serviceChargeMinor',v_service,
    'deliveryFeeMinor',v_delivery,'posOrderCount',v_pos,
    'onlineOrderCount',v_online,'allocatedPaymentsMinor',v_allocated,
    'postedRefundsMinor',v_refunds,'netSalesMinor',v_allocated-v_refunds,
    'cashPaymentsMinor',v_cash,'cashRefundsMinor',v_cash_refunds,
    'cashSalesNetMinor',v_cash-v_cash_refunds,
    'operatingExpensesMinor',v_expenses+v_bank_fees,
    'manualExpensesMinor',v_expenses,'staffPaymentsMinor',v_staff_expenses,
    'bankFeesMinor',v_bank_fees,
    'totalExpensesMinor',v_expenses+v_staff_expenses+v_bank_fees,
    'cogsMinor',case when v_missing>0 then null else v_cogs end,
    'estimatedOperatingProfitMinor',
       case when v_missing>0 then null
         else v_allocated-v_refunds-v_cogs-v_expenses-v_staff_expenses-v_bank_fees end,
    'wasteCostMinor',v_waste,'missingInventoryCostCount',v_missing,
    'unattributedPaymentCount',v_unmapped,
    'paymentBreakdown',v_breakdown,'cashierReconciliations',v_reconciliations,
    'missingCashierReconciliationCount',v_recon_missing,
    'postFinalizationAdjustmentsMinor',v_adjustments,
    'financialFinalized',exists(
      select 1 from public.end_day_financial_snapshots z
      where z.business_id=v_business_id and z.shop_id=p_shop_id
        and z.business_day_id=v_day.id)
  ) || private.plan7_shop_money_at_day_v1(v_business_id,p_shop_id,v_day.id);
end;
$$;


commit;
