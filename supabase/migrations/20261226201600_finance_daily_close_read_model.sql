-- Read-only, authoritative daily close projection. Each allocation and posted
-- refund is counted once; use persisted physical counts, never infer actuals.
create function private.daily_close_variance_v1(p_shop_id uuid,p_start date,p_end date,p_cash_only boolean)
returns jsonb language sql stable set search_path=pg_catalog,public,private as $$
  with cash_days as (
    select d.id,sum(l.difference_minor)::bigint as delta,
      sum(greatest(-l.difference_minor,0))::bigint as shortage,
      sum(greatest(l.difference_minor,0))::bigint as surplus
    from public.business_days d
    join public.reconciliations r on r.shop_id=d.shop_id and r.business_day_id=d.id
    join public.reconciliation_lines l on l.shop_id=r.shop_id and l.reconciliation_id=r.id
    where d.shop_id=p_shop_id and d.status='CLOSED' and (not p_cash_only or l.logic_type_snapshot='CASH')
      and (p_start is null or d.started_at >= p_start::timestamp at time zone 'Africa/Cairo')
      and (p_end is null or d.started_at < (p_end+1)::timestamp at time zone 'Africa/Cairo')
    group by d.id
  )
  select jsonb_build_object('count',count(*),'signedMinor',coalesce(sum(delta),0),
    'shortfallMinor',coalesce(sum(shortage),0),'surplusMinor',coalesce(sum(surplus),0))
  from cash_days;
$$;
revoke all on function private.daily_close_variance_v1(uuid,date,date,boolean) from public,anon,authenticated,service_role;

create function public.finance_daily_close_v1(p_actor_employee_id uuid,p_shop_id uuid,p_start_date date default null,p_end_date date default null)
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
  with selected_days as materialized (
    select d.* from public.business_days d
    where d.shop_id=p_shop_id
      and d.started_at>=v_start::timestamp at time zone 'Africa/Cairo'
      and d.started_at<(v_end+1)::timestamp at time zone 'Africa/Cairo'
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

create function public.finance_daily_close_orders_v1(
  p_actor_employee_id uuid,p_shop_id uuid,p_business_day_id uuid,
  p_payment_method_id uuid default null,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,private as $$
declare v_business uuid; v_authorized boolean; v_orders jsonb; v_count bigint;
begin
  select a.business_id,a.authorized into v_business,v_authorized
  from public.resolve_admin_authorization_v1(p_actor_employee_id,p_shop_id,'finance.view') a;
  if not coalesce(v_authorized,false) or v_business is null then
    return jsonb_build_object('ok',false,'code','permission_forbidden');
  end if;
  if p_offset is null or p_offset<0 or p_offset>100000 or not exists(
    select 1 from public.business_days where id=p_business_day_id and shop_id=p_shop_id
  ) or (p_payment_method_id is not null and not exists(
    select 1 from public.payment_methods where id=p_payment_method_id and shop_id=p_shop_id
  )) then return jsonb_build_object('ok',false,'code','invalid_daily_close_orders'); end if;
  with allocations as (
    select o.id,o.display_order_no,o.status,o.created_at,
      sum(p.allocated_minor) allocated,
      sum(coalesce((select sum(r.amount_minor) from public.admin_order_refunds r
        where r.business_id=v_business and r.shop_id=p.shop_id and r.payment_id=p.id and r.order_id=p.order_id and r.state='POSTED'),0)) refunded
    from public.orders o join private.recognized_order_payments_v2 p on o.id=p.order_id and o.shop_id=p.shop_id
    where o.shop_id=p_shop_id and o.business_day_id=p_business_day_id and p.allocated_minor>0
      and (p_payment_method_id is null or p.payment_method_id=p_payment_method_id)
    group by o.id
  ), page as (
    select * from allocations order by created_at desc,id desc limit 100 offset p_offset
  )
  select (select count(*) from allocations),
    coalesce(jsonb_agg(jsonb_build_object('orderId',id,'orderNo',display_order_no,'status',status,'createdAt',created_at,
      'allocatedMinor',allocated,'refundMinor',refunded,'netMinor',allocated-refunded)
      order by created_at desc,id desc),'[]'::jsonb)
  into v_count,v_orders from page;
  if jsonb_path_exists(v_orders,'$.** ? (@.type() == "number" && (@ > 9007199254740991 || @ < -9007199254740991))') then
    return jsonb_build_object('ok',false,'code','daily_close_amount_out_of_range');
  end if;
  return jsonb_build_object('ok',true,'orders',v_orders,'totalCount',v_count);
end;
$$;
revoke all on function public.finance_daily_close_orders_v1(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.finance_daily_close_orders_v1(uuid,uuid,uuid,uuid,integer) to service_role;
