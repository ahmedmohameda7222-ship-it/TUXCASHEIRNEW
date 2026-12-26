-- Shared exact-day projection; Home never asks for lifetime variance or historic reports.
create function private.finance_daily_day_projection_v1(v_business uuid,p_shop_id uuid,p_day_ids uuid[]) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,private as $$
declare v_days jsonb;
begin
  with selected_days as materialized (
    select d.* from public.business_days d
    where d.shop_id=p_shop_id and d.id=any(p_day_ids)
  ), selected_orders as materialized (
    select o.* from public.orders o join selected_days d on d.id=o.business_day_id and d.shop_id=o.shop_id
  ), allocations as materialized (
    select o.business_day_id,p.id,p.order_id,p.payment_method_id,p.payment_method_label_snapshot,p.logic_type_snapshot,p.allocated_minor,p.created_at,
      coalesce((select sum(r.amount_minor) from public.admin_order_refunds r
        where r.business_id=v_business and r.shop_id=p.shop_id and r.payment_id=p.id and r.order_id=p.order_id and r.state='POSTED'),0)::bigint refund_minor
    from private.recognized_order_payments_v2 p join selected_orders o on o.id=p.order_id and o.shop_id=p.shop_id
    where p.allocated_minor>0
  ), method_totals as (
    select business_day_id,payment_method_id,
      (array_agg(payment_method_label_snapshot order by created_at desc,id desc))[1] as label,
      (array_agg(logic_type_snapshot order by created_at desc,id desc))[1] as logic_type,
      count(distinct order_id) order_count,sum(allocated_minor) allocated,sum(refund_minor) refunded
    from allocations group by business_day_id,payment_method_id
  ), line_data as (
    select d.id day_id,r.created_at,l.*
    from selected_days d join public.reconciliations r on r.shop_id=d.shop_id and r.business_day_id=d.id
    join public.reconciliation_lines l on l.shop_id=r.shop_id and l.reconciliation_id=r.id
    where d.status='CLOSED'
  ), method_keys as (
    select business_day_id day_id,payment_method_id from method_totals
    union select day_id,payment_method_id from line_data
    union select d.id,m.id from selected_days d cross join public.payment_methods m
      where m.shop_id=d.shop_id and m.active and m.created_at<=coalesce(d.ended_at,greatest(d.started_at,now()))
  ), methods as (
    select k.day_id,jsonb_agg(jsonb_build_object('id',k.payment_method_id,
      'label',coalesce(l.payment_method_label_snapshot,t.label,m.display_name),
      'logicType',coalesce(l.logic_type_snapshot,t.logic_type,m.logic_type),
      'orderCount',coalesce(t.order_count,0),'allocatedMinor',coalesce(t.allocated,0),
      'refundMinor',coalesce(t.refunded,0),'netMinor',coalesce(t.allocated,0)-coalesce(t.refunded,0))
      order by coalesce(l.logic_type_snapshot,t.logic_type,m.logic_type)<>'CASH',
        m.sort_order,k.payment_method_id) as items
    from method_keys k join public.payment_methods m on m.id=k.payment_method_id and m.shop_id=p_shop_id
    left join method_totals t on t.business_day_id=k.day_id and t.payment_method_id=k.payment_method_id
    left join line_data l on l.day_id=k.day_id and l.payment_method_id=k.payment_method_id
    group by k.day_id
  ), physical as (
    select day_id,jsonb_build_object('countedAt',min(created_at),'lines',
      jsonb_agg(jsonb_build_object('paymentMethodId',payment_method_id,
        'label',payment_method_label_snapshot,'logicType',logic_type_snapshot,
        'expectedMinor',expected_minor,'actualMinor',actual_minor,'varianceMinor',difference_minor,'reason',variance_reason)
        order by payment_method_id)) as reconciliation,
      sum(expected_minor) filter(where logic_type_snapshot='CASH') expected,
      sum(actual_minor) filter(where logic_type_snapshot='CASH') actual,
      sum(difference_minor) filter(where logic_type_snapshot='CASH') variance
    from line_data group by day_id
  ), sales as (
    select business_day_id,count(distinct order_id) paid_count,sum(allocated_minor) allocated,
      sum(refund_minor) refunded from allocations group by business_day_id
  ), orders as (
    select business_day_id,count(*) cnt from selected_orders group by business_day_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'businessDayId',d.id,'businessDayStatus',d.status,'startedAt',d.started_at,'endedAt',d.ended_at,
    'localDate',(d.started_at at time zone 'Africa/Cairo')::date,
    'orderCount',coalesce(o.cnt,0),'paidOrderCount',coalesce(s.paid_count,0),
    'grossPaymentsMinor',coalesce(s.allocated,0),'postedRefundsMinor',coalesce(s.refunded,0),
    'netSalesMinor',coalesce(s.allocated,0)-coalesce(s.refunded,0),'paymentMethods',coalesce(m.items,'[]'::jsonb),
    'reconciliation',p.reconciliation,'cashExpectedMinor',p.expected,'cashActualMinor',p.actual,'cashVarianceMinor',p.variance,
    'financialFinalized',exists(select 1 from public.end_day_financial_snapshots z where z.business_id=v_business and z.shop_id=d.shop_id and z.business_day_id=d.id)
  ) order by d.started_at desc,d.id),'[]'::jsonb) into v_days
  from selected_days d left join methods m on m.day_id=d.id left join physical p on p.day_id=d.id
    left join sales s on s.business_day_id=d.id left join orders o on o.business_day_id=d.id;
  return v_days;
end;
$$;
revoke all on function private.finance_daily_day_projection_v1(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;

create or replace function public.finance_daily_close_v1(p_actor_employee_id uuid,p_shop_id uuid,p_start_date date default null,p_end_date date default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare
  v_business uuid; v_authorized boolean; v_today date:=(now() at time zone 'Africa/Cairo')::date;
  v_start date; v_end date; v_week date; v_days jsonb; v_result jsonb;
begin
  select a.business_id,a.authorized into v_business,v_authorized
    from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'finance.view') a;
  if not coalesce(v_authorized,false) or v_business is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  v_end:=coalesce(p_end_date,v_today);
  v_start:=coalesce(p_start_date,v_end-30);
  v_week:=v_today-extract(dow from v_today)::int;
  if v_end<v_start or v_end-v_start>366 then
    return jsonb_build_object('ok',false,'code','invalid_daily_close_range');
  end if;
  v_days:=private.finance_daily_day_projection_v1(v_business,p_shop_id,array(
    select d.id from public.business_days d where d.shop_id=p_shop_id
      and d.started_at>=v_start::timestamp at time zone 'Africa/Cairo'
      and d.started_at<(v_end+1)::timestamp at time zone 'Africa/Cairo'));
  v_result:=jsonb_build_object('ok',true,'days',v_days,'startDate',v_start,'endDate',v_end,'variance',jsonb_build_object(
    'lifetime',private.daily_close_variance_v1(p_shop_id,null,null,false),
    'selectedRange',private.daily_close_variance_v1(p_shop_id,v_start,v_end,false),
    'week',private.daily_close_variance_v1(p_shop_id,v_week,v_today,false),
    'today',private.daily_close_variance_v1(p_shop_id,v_today,v_today,false)),
    'cashVariance',jsonb_build_object(
    'lifetime',private.daily_close_variance_v1(p_shop_id,null,null,true),
    'selectedRange',private.daily_close_variance_v1(p_shop_id,v_start,v_end,true),
    'week',private.daily_close_variance_v1(p_shop_id,v_week,v_today,true),
    'today',private.daily_close_variance_v1(p_shop_id,v_today,v_today,true)));
  if jsonb_path_exists(v_result,'$.** ? (@.type() == "number" && (@ > 9007199254740991 || @ < -9007199254740991))') then
    return jsonb_build_object('ok',false,'code','daily_close_amount_out_of_range');
  end if;
  return v_result;
end;
$$;
revoke all on function public.finance_daily_close_v1(uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.finance_daily_close_v1(uuid,uuid,date,date) to service_role;

-- Strictly one authorized shop; active business day takes precedence even after midnight.
create function public.read_admin_home_v1(p_actor_employee_id uuid,p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare
  v_business uuid; v_authorized boolean; v_today date:=(now() at time zone 'Africa/Cairo')::date;
  v_day public.business_days%rowtype; v_sales jsonb; v_result jsonb;
  v_finance boolean; v_orders boolean; v_inventory boolean; v_staff boolean;
  v_low bigint; v_out bigint; v_active bigint; v_pending bigint; v_staff_rows jsonb;
begin
  select a.business_id,a.authorized into v_business,v_authorized
  from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'reports.view') a;
  if not coalesce(v_authorized,false) or v_business is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  v_finance:=exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'finance.view') a where a.authorized);
  v_orders:=exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'orders.view') a where a.authorized);
  v_inventory:=exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'inventory.view') a where a.authorized);
  v_staff:=exists(select 1 from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'staff.view') a where a.authorized);
  select d.* into v_day from public.business_days d where d.shop_id=p_shop_id
    and (d.status='OPEN' or (d.started_at >= v_today::timestamp at time zone 'Africa/Cairo'
      and d.started_at < (v_today+1)::timestamp at time zone 'Africa/Cairo'))
    order by (d.status='OPEN') desc,d.started_at desc,d.id limit 1;
  if v_finance and v_day.id is not null then
    v_sales:=private.finance_daily_day_projection_v1(v_business,p_shop_id,array[v_day.id])->0;
  end if;
  if v_orders then
    select count(*) into v_active from public.orders o where o.shop_id=p_shop_id and o.status='ACTIVE';
    select count(*) into v_pending from public.online_order_requests r where r.shop_id=p_shop_id and r.status='PENDING';
  end if;
  if v_inventory then select low_stock_count,out_of_stock_count into v_low,v_out from private.inventory_stock_alert_counts_v1(array[p_shop_id]); end if;
  if v_staff then
    select coalesce(jsonb_agg(jsonb_build_object('id',staff.id,'name',staff.display_name,'startedAt',staff.started_at) order by staff.display_name,staff.id),'[]'::jsonb) into v_staff_rows
    from (select w.id,w.display_name,min(s.started_at) started_at from public.worker_sessions s
      join public.workers w on w.id=s.worker_id and w.shop_id=s.shop_id
      join public.business_days d on d.id=s.business_day_id and d.shop_id=s.shop_id
      where s.shop_id=p_shop_id and s.ended_at is null and d.status='OPEN' and w.active
      group by w.id,w.display_name) staff;
  end if;
  v_result:=jsonb_build_object('ok',true,'shopId',p_shop_id,'today',v_today,'asOf',now(),
    'day',case when v_day.id is null then null else jsonb_build_object('id',v_day.id,'status',v_day.status,'date',(v_day.started_at at time zone 'Africa/Cairo')::date,'startedAt',v_day.started_at) end,
    'netSalesMinor',case when v_finance then coalesce((v_sales->>'netSalesMinor')::bigint,0) end,
    'paidOrderCount',case when v_finance then coalesce((v_sales->>'paidOrderCount')::bigint,0) end,
    'paymentMethods',case when v_finance then coalesce(v_sales->'paymentMethods','[]'::jsonb) end,
    'activeOrderCount',v_active,'pendingOnlineCount',v_pending,'lowStockCount',v_low,'outOfStockCount',v_out,'staff',v_staff_rows);
  if jsonb_path_exists(v_result,'$.** ? (@.type() == "number" && (@ > 9007199254740991 || @ < -9007199254740991))') then return jsonb_build_object('ok',false,'code','home_amount_out_of_range'); end if;
  return v_result;
end;
$$;
revoke all on function public.read_admin_home_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_admin_home_v1(uuid,uuid) to service_role;
-- Polling the live workspace must not scan the entire historical orders list.
create index if not exists orders_shop_active_home_idx on public.orders(shop_id) where status='ACTIVE';
